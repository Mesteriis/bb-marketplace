// P3A-07, проверки (1) и негативная: запись meta, роль, счётчик поколения.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "./unit-of-work.ts";
import { BACKUP_META_KEYS, bumpPersistGen, compareAndSetMeta, putMeta, readMeta, setKeyState, setRole, validateBackupMeta } from "./meta.ts";
import { initIdentity } from "./instance-identity.ts";

let st: TestStorage;
let uow: UnitOfWork;
let seq = 0;
const newId = () => `uuid-${++seq}`;
const deps = () => ({ newId, now: () => 1000, createdBy: "system" });

beforeEach(() => {
  seq = 0;
  st = createTestStorage();
  runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 });
  uow = createUnitOfWork(st.port, () => null);
});
afterEach(() => st.close());

const meta = () => {
  const r = uow.read((rd) => readMeta(rd));
  if (!r.ok || r.value === null) throw new Error("meta не прочитана");
  return r.value;
};

describe("readMeta", () => {
  it("без initIdentity возвращает null", () => {
    expect(uow.read((rd) => readMeta(rd))).toEqual({ ok: true, value: null });
  });

  it("нечисловой persist_gen — отказ meta_unreadable", () => {
    initIdentity(uow, deps());
    st.port.run("UPDATE meta SET value='abc' WHERE key='persist_gen'");
    const r = uow.read((rd) => readMeta(rd));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ code: "invalid_argument", reason: "meta_unreadable" });
  });
});

describe("initIdentity", () => {
  it("(1) дважды возвращает один и тот же instance_uuid и не плодит строки", () => {
    const a = initIdentity(uow, deps());
    const b = initIdentity(uow, deps());
    expect(a.ok && b.ok).toBe(true);
    expect(a).toEqual(b);
    expect(meta().instanceUuid).toBe("uuid-1");
    expect(st.port.get("SELECT COUNT(*) AS n FROM meta WHERE key='instance_uuid'")).toEqual({ n: 1 });
    expect(seq).toBe(2); // второй вызов новых идентификаторов не создаёт
  });

  it("начальные значения: standalone, поколение 0, ключ ok, без кластера и восстановления", () => {
    initIdentity(uow, deps());
    expect(meta()).toEqual({
      instanceUuid: "uuid-1", nodeId: "uuid-2", clusterId: null, role: "standalone", persistGen: 0, keyState: "ok", restoredFrom: null,
    });
  });
});

describe("роль и состояние ключа", () => {
  beforeEach(() => void initIdentity(uow, deps()));

  it.each(["controller", "participant", "standalone"] as const)("роль %s принимается", (role) => {
    expect(setRole(uow, role, { now: 2000, createdBy: "system" }).ok).toBe(true);
    expect(meta().role).toBe(role);
  });

  it.each(["admin", "", "Controller", "controller "])("негативная: роль «%s» отвергается, прежняя сохраняется", (role) => {
    const r = setRole(uow, role, { now: 2000, createdBy: "system" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("invalid_argument");
    expect(meta().role).toBe("standalone");
  });

  it("key_state: key_missing принимается, чужое значение отвергается", () => {
    expect(setKeyState(uow, "key_missing", { now: 2000, createdBy: "system" }).ok).toBe(true);
    expect(meta().keyState).toBe("key_missing");
    const r = setKeyState(uow, "lost", { now: 2000, createdBy: "system" });
    expect(r.ok).toBe(false);
    expect(meta().keyState).toBe("key_missing");
  });
});

describe("bumpPersistGen", () => {
  beforeEach(() => void initIdentity(uow, deps()));

  it("растёт на 1 внутри единицы работы и возвращает новое значение", () => {
    expect(uow.run((tx) => bumpPersistGen(tx, 3000))).toEqual({ ok: true, value: 1 });
    expect(uow.run((tx) => bumpPersistGen(tx, 3000))).toEqual({ ok: true, value: 2 });
    expect(meta().persistGen).toBe(2);
  });

  it("откат единицы работы откатывает и счётчик", () => {
    expect(() =>
      uow.run((tx) => {
        bumpPersistGen(tx, 3000);
        throw new Error("сбой");
      }),
    ).toThrow("сбой");
    expect(meta().persistGen).toBe(0);
  });

  it("без идентичности — исключение, а не тихий ноль", () => {
    st.port.run("DELETE FROM meta WHERE key='persist_gen'");
    expect(() => uow.run((tx) => bumpPersistGen(tx, 3000))).toThrow(/persist_gen/);
  });
});

describe("putMeta (F-07)", () => {
  beforeEach(() => void initIdentity(uow, deps()));

  it.each([["role", "admin"], ["key_state", "lost"], ["persist_gen", "-1"], ["persist_gen", "1.5"], ["persist_gen", "99999999999999999999"], ["persist_gen", "9007199254740992"]])("%s=«%s» отвергается и не записывается", (key, value) => {
    expect(() => uow.run((tx) => putMeta(tx, key, value, { now: 2000, createdBy: "system" }))).toThrow(/Недопустимое значение/);
    expect(meta().role).toBe("standalone");
    expect(meta().keyState).toBe("ok");
    expect(meta().persistGen).toBe(0);
  });
});

describe("readMeta: повреждение прямо в базе (M-2, D-04)", () => {
  beforeEach(() => void initIdentity(uow, deps()));
  const broken = (key: string, value: string) => {
    st.port.run("UPDATE meta SET value=? WHERE key=?", [value, key]);
    return uow.read((rd) => readMeta(rd));
  };

  it.each([["role", "admin"], ["key_state", "lost"], ["persist_gen", "-1"], ["persist_gen", "99999999999999999999"]])("%s=«%s» → meta_unreadable", (key, value) => {
    const r = broken(key, value);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.reason).toBe("meta_unreadable");
  });

  it("отсутствие node_id → meta_unreadable", () => {
    st.port.run("DELETE FROM meta WHERE key='node_id'");
    const r = uow.read((rd) => readMeta(rd));
    expect(r.ok).toBe(false);
  });

  it("M-3: обновление через putMeta не меняет created_at и created_by", () => {
    uow.run((tx) => putMeta(tx, "role", "controller", { now: 9999, createdBy: "other" }));
    expect(st.port.get("SELECT created_at, updated_at, created_by FROM meta WHERE key='role'")).toEqual({ created_at: 1000, updated_at: 9999, created_by: "system" });
  });
});

// P3A-07c (T333): ключи `backup_*` пишутся через putMeta по закрытому перечню (ADR-0002 §3, T312 R-05, T325 п.7).
describe("putMeta: закрытый перечень backup_* (P3A-07c)", () => {
  beforeEach(() => void initIdentity(uow, deps()));
  const ctx = { now: 2000, createdBy: "backup" };
  const value = (key: string) => st.port.get<{ value: string }>("SELECT value FROM meta WHERE key=?", [key])?.value;

  it.each([
    ["backup_last_file", "imperium-11111111-20261219T101530123Z-v1.db"],
    ["backup_last_sha256", "a".repeat(64)],
    ["backup_last_verified_at", "1797675330123"],
    ["backup_verified_for_version", "2"],
  ])("(1) %s допустим и записан", (key, v) => {
    expect(uow.run((tx) => putMeta(tx, key, v, ctx))).toEqual({ ok: true, value: undefined });
    expect(value(key)).toBe(v);
  });

  it("(1) backup_other → invalid_argument, строка не создана", () => {
    const r = uow.run((tx) => putMeta(tx, "backup_other", "x", ctx));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("invalid_argument");
    expect(value("backup_other")).toBeUndefined();
  });

  it.each([["2x"], [""], ["-1"], ["1.5"], [" 2"], ["２"], ["007"], ["00"], ["9007199254740992"], ["99999999999999999999"]])("(2) backup_verified_for_version=«%s» → invalid_argument", (v) => {
    const r = uow.run((tx) => putMeta(tx, "backup_verified_for_version", v, ctx));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("invalid_argument");
    expect(value("backup_verified_for_version")).toBeUndefined();
  });

  it.each([["backup_last_verified_at", "вчера"], ["backup_last_verified_at", ""], ["backup_last_verified_at", "9007199254740992"], ["backup_last_verified_at", "-1"], ["backup_last_verified_at", "1.5"], ["backup_last_verified_at", "NaN"], ["backup_last_file", ""], ["backup_last_sha256", ""], ["backup_last_file", " "], ["backup_last_sha256", "\t"]])("%s=«%s» → invalid_argument", (key, v) => {
    const r = uow.run((tx) => putMeta(tx, key, v, ctx));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("invalid_argument");
  });

  it("отказ внутри единицы откатывает и допустимые записи той же единицы", () => {
    const r = uow.run((tx) => {
      putMeta(tx, "backup_last_file", "f.db", ctx);
      putMeta(tx, "backup_other", "x", ctx);
    });
    expect(r.ok).toBe(false);
    expect(value("backup_last_file")).toBeUndefined();
  });

  it.each([["backup_last_verified_at", "9007199254740991"], ["backup_verified_for_version", "0"], ["backup_verified_for_version", "9007199254740991"]])("граница: %s=«%s» допустимо", (key, v) => {
    expect(uow.run((tx) => putMeta(tx, key, v, ctx)).ok).toBe(true);
  });

  it.each([["x_backup_a"], ["backup"], ["backupx"], ["Backup_other"]])("ключ с иным префиксом «%s» пишется как раньше", (key) => {
    expect(uow.run((tx) => putMeta(tx, key, "v", ctx)).ok).toBe(true);
    expect(value(key)).toBe("v");
  });

  it("(3) validateBackupMeta без Tx: границы backup_last_verified_at", () => {
    expect(validateBackupMeta("backup_last_verified_at", "-1")).toMatchObject({ ok: false, reason: "meta_backup_value" });
    expect(validateBackupMeta("backup_last_verified_at", "1.5")).toMatchObject({ ok: false, reason: "meta_backup_value" });
    expect(validateBackupMeta("backup_last_verified_at", "9007199254740992")).toMatchObject({ ok: false, reason: "meta_backup_value" });
    expect(validateBackupMeta("backup_last_verified_at", "9007199254740991")).toEqual({ ok: true });
    expect(validateBackupMeta("backup_last_verified_at", "0")).toEqual({ ok: true });
  });

  it("validateBackupMeta: ключ вне перечня, формат версии, пустые значения", () => {
    expect(validateBackupMeta("backup_other", "x")).toMatchObject({ ok: false, reason: "meta_backup_key" });
    expect(validateBackupMeta("backup_verified_for_version", "2x")).toMatchObject({ ok: false, reason: "meta_backup_value" });
    expect(validateBackupMeta("backup_verified_for_version", "007")).toMatchObject({ ok: false });
    expect(validateBackupMeta("backup_verified_for_version", "2")).toEqual({ ok: true });
    expect(validateBackupMeta("backup_last_file", " ")).toMatchObject({ ok: false });
    expect(validateBackupMeta("backup_last_sha256", "a".repeat(64))).toEqual({ ok: true });
  });

  // Сверка перечня с литералом ADR-0002 §3 (не проверка runBackup — P8-02c).
  it("перечень BACKUP_META_KEYS равен литералу из ADR-0002 §3", () => {
    expect([...BACKUP_META_KEYS]).toEqual(["backup_last_file", "backup_last_sha256", "backup_last_verified_at", "backup_verified_for_version"]);
  });
});

// P3A-07d (T447) + P3A-07e (T501): версия графа задач `task_graph_rev:<campaign_id>` — запись только условная, шагом +1
// (data-schema.md §1, §7a; C-DOM-1 Q9).
describe("compareAndSetMeta и putMeta: task_graph_rev (P3A-07d, P3A-07e)", () => {
  beforeEach(() => void initIdentity(uow, deps()));
  const ctx = { now: 2000, createdBy: "graph" };
  const value = (key: string) => st.port.get<{ value: string }>("SELECT value FROM meta WHERE key=?", [key])?.value;
  const cas = (key: string, expected: string, next: string, c = ctx) => uow.run((tx) => compareAndSetMeta(tx, key, expected, next, c));
  /** Исходное состояние строки — прямой вставкой: `putMeta` ключ версии графа больше не принимает. */
  const seed = (key: string, v: string) => st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')", [key, v]);
  const refused = (r: { ok: boolean; error?: unknown }, reason: string) => {
    expect(r.ok).toBe(false);
    expect(r).toMatchObject({ error: { code: "invalid_argument", reason } });
  };

  it("(P3A-07e 6) putMeta ключа версии графа → invalid_argument/meta_task_graph_cas_only, строка не создана", () => {
    refused(uow.run((tx) => putMeta(tx, "task_graph_rev:c1", "3", ctx)), "meta_task_graph_cas_only");
    expect(value("task_graph_rev:c1")).toBeUndefined();
    seed("task_graph_rev:c5", "3");
    refused(uow.run((tx) => putMeta(tx, "task_graph_rev:c5", "9", ctx)), "meta_task_graph_cas_only");
    expect(value("task_graph_rev:c5")).toBe("3");
  });

  it.each([["task_graph_rev:"], ["task_graph_rev"], ["task_graph_rev: "]])("(1) putMeta, пустой campaign_id, ключ «%s» → meta_task_graph_key", (k) => {
    refused(uow.run((tx) => putMeta(tx, k, "3", ctx)), "meta_task_graph_key");
  });

  it("(1) шаг: «3»→«4» — true; значение «4»", () => {
    seed("task_graph_rev:c1", "3");
    expect(cas("task_graph_rev:c1", "3", "4")).toEqual({ ok: true, value: true });
    expect(value("task_graph_rev:c1")).toBe("4");
  });

  it.each([["3", "3"], ["3", "1"], ["3", "5"], ["0", "0"], ["3", "03"]])("(1) R-01: compareAndSetMeta(«%s»→«%s») → meta_task_graph_step, значение «3»", (e, n) => {
    seed("task_graph_rev:c1", "3");
    refused(cas("task_graph_rev:c1", e, n), "meta_task_graph_step");
    expect(value("task_graph_rev:c1")).toBe("3");
  });

  it("(1) нет ключа = «0»: («0»,«2») → отказ шага, ключ не создан; («0»,«1») → true", () => {
    refused(cas("task_graph_rev:c2", "0", "2"), "meta_task_graph_step");
    refused(cas("task_graph_rev:c2", "0", "0"), "meta_task_graph_step");
    expect(value("task_graph_rev:c2")).toBeUndefined();
    expect(cas("task_graph_rev:c2", "0", "1")).toEqual({ ok: true, value: true });
    expect(value("task_graph_rev:c2")).toBe("1");
  });

  it("(1) верхняя граница: («9007199254740990»,«9007199254740991») → true; следующий шаг за Number.isSafeInteger → meta_task_graph_value", () => {
    seed("task_graph_rev:max", "9007199254740990");
    expect(cas("task_graph_rev:max", "9007199254740990", "9007199254740991")).toEqual({ ok: true, value: true });
    expect(value("task_graph_rev:max")).toBe("9007199254740991");
    refused(cas("task_graph_rev:max", "9007199254740991", "9007199254740992"), "meta_task_graph_value");
    expect(value("task_graph_rev:max")).toBe("9007199254740991");
  });

  it.each([
    ["2", "03"], ["0", "01"], ["9", "010"], ["02", "3"], ["2", "+3"], ["2", " 3"], ["2", "3.0"], ["2", "3e0"], ["-0", "1"],
  ])("T516 R-01: неканоническая запись («%s»→«%s») → meta_task_graph_value, значение не меняется", (e, n) => {
    seed("task_graph_rev:c1", "2");
    refused(cas("task_graph_rev:c1", e, n), "meta_task_graph_value");
    expect(value("task_graph_rev:c1")).toBe("2");
    expect(st.port.get("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'task_graph_rev%'")).toEqual({ n: 1 });
  });

  it("T516 R-01: («0»,«01») при отсутствии ключа — ключ не создаётся", () => {
    refused(cas("task_graph_rev:c2", "0", "01"), "meta_task_graph_value");
    expect(value("task_graph_rev:c2")).toBeUndefined();
  });

  it.each([["9", "10"], ["0", "1"], ["9007199254740990", "9007199254740991"]])("T516 R-01: каноническая («%s»→«%s») → true", (e, n) => {
    seed("task_graph_rev:c1", e);
    expect(cas("task_graph_rev:c1", e, n)).toEqual({ ok: true, value: true });
    expect(value("task_graph_rev:c1")).toBe(n);
  });

  it("(2) не совпало ожидаемое при верном шаге → false, значение не меняется", () => {
    seed("task_graph_rev:c1", "4");
    expect(cas("task_graph_rev:c1", "3", "4")).toEqual({ ok: true, value: false });
    expect(cas("task_graph_rev:c1", "9", "10")).toEqual({ ok: true, value: false });
    expect(value("task_graph_rev:c1")).toBe("4");
  });

  it("(2) нет ключа: («1»,«2») → false, ключ не создан; повтор («0»,«1») → false", () => {
    expect(cas("task_graph_rev:c2", "1", "2")).toEqual({ ok: true, value: false });
    expect(value("task_graph_rev:c2")).toBeUndefined();
    cas("task_graph_rev:c2", "0", "1");
    expect(cas("task_graph_rev:c2", "0", "1")).toEqual({ ok: true, value: false });
    expect(value("task_graph_rev:c2")).toBe("1");
  });

  it("(2) существующий ключ при expected «0»: false, значение не перезаписано", () => {
    seed("task_graph_rev:c4", "3");
    expect(cas("task_graph_rev:c4", "0", "1")).toEqual({ ok: true, value: false });
    expect(value("task_graph_rev:c4")).toBe("3");
  });

  it("(5) M17: создание через CAS пишет created_by/created_at из контекста; повтор с другим контекстом их не меняет", () => {
    cas("task_graph_rev:c3", "0", "1", { now: 1700000000000, createdBy: "operator-7" });
    expect(st.port.get("SELECT value, created_at, updated_at, created_by FROM meta WHERE key='task_graph_rev:c3'")).toEqual({
      value: "1", created_at: 1700000000000, updated_at: 1700000000000, created_by: "operator-7",
    });
    cas("task_graph_rev:c3", "1", "2", { now: 1700000005000, createdBy: "other" });
    expect(st.port.get("SELECT value, created_at, updated_at, created_by FROM meta WHERE key='task_graph_rev:c3'")).toEqual({
      value: "2", created_at: 1700000000000, updated_at: 1700000005000, created_by: "operator-7",
    });
  });

  it("(2) разные кампании независимы", () => {
    cas("task_graph_rev:a", "0", "1");
    expect(value("task_graph_rev:b")).toBeUndefined();
    expect(cas("task_graph_rev:b", "1", "2")).toEqual({ ok: true, value: false });
  });

  it.each([
    ["c1"], ["01HZXABCDEFGHJKMNPQRSTVWXY"], ["018f3c2a-7b1d-7c3e-9a10-0123456789ab"], ["a_b-c"], ["A".repeat(128)],
  ])("(3) R-02: campaign_id «%s» допустим", (id) => {
    expect(cas(`task_graph_rev:${id}`, "0", "1")).toEqual({ ok: true, value: true });
    expect(value(`task_graph_rev:${id}`)).toBe("1");
  });

  it.each([
    ["a:b"], [" x"], ["x "], ["\tx"], ["x\n"], [""], ["ж"], ["A".repeat(129)], ["a.b"], ["a/b"],
  ])("(3) R-02: campaign_id «%j» → meta_task_graph_key, строка не создана", (id) => {
    refused(cas(`task_graph_rev:${id}`, "0", "1"), "meta_task_graph_key");
    expect(st.port.get("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'task_graph_rev%'")).toEqual({ n: 0 });
  });

  it.each([
    ["task_graph_rev:", "0", "1", "meta_task_graph_key"],
    ["task_graph_rev", "0", "1", "meta_task_graph_key"],
    ["role", "standalone", "controller", "meta_task_graph_key"],
    ["backup_last_file", "a", "b", "meta_task_graph_key"],
    ["task_graph_rev:c1", "03", "4", "meta_task_graph_value"],
    ["task_graph_rev:c1", "3", "-1", "meta_task_graph_value"],
    ["task_graph_rev:c1", "3", "1.0", "meta_task_graph_value"],
    ["task_graph_rev:c1", "x", "4", "meta_task_graph_value"],
  ])("compareAndSetMeta(%s, «%s», «%s») → invalid_argument/%s без записи", (k, e, n, reason) => {
    refused(cas(k, e, n), reason);
    expect(value("task_graph_rev:c1")).toBeUndefined();
    expect(value("role")).toBe("standalone");
  });

  it("отказ откатывает всю единицу: запись до отказа не сохраняется", () => {
    const r = uow.run((tx) => {
      compareAndSetMeta(tx, "task_graph_rev:c1", "0", "1", ctx);
      compareAndSetMeta(tx, "task_graph_rev:c1", "1", "3", ctx);
    });
    refused(r, "meta_task_graph_step");
    expect(value("task_graph_rev:c1")).toBeUndefined();
  });

  it("(6) закрытый перечень backup_* и прочие ключи putMeta не затронуты", () => {
    expect(uow.run((tx) => putMeta(tx, "backup_other", "x", ctx)).ok).toBe(false);
    expect(uow.run((tx) => putMeta(tx, "backup_verified_for_version", "2", ctx)).ok).toBe(true);
    expect(uow.run((tx) => putMeta(tx, "backup_task_graph_rev:c1", "3", ctx)).ok).toBe(false);
    expect(uow.run((tx) => putMeta(tx, "task_graph_revx", "1", ctx)).ok).toBe(true);
  });
});
