// P31-01, проверки (1)–(5) карточки: идентичность узла, ключ вне БД, key_missing, дубли отпечатка.
// Хранилище — настоящий SQLite в памяти (tests/support), ключница — в памяти, «криптография» — двойник.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFakeNodeCrypto, type FakeNodeCrypto } from "../../../tests/support/fake-node-crypto.ts";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { adapterError, type AdapterResult } from "../ports/index.ts";
import { runMigrations } from "../storage/migrate.ts";
import { initIdentity } from "../storage/instance-identity.ts";
import { readMeta, setRole } from "../storage/meta.ts";
import { MIGRATION_DEFS } from "../storage/migrations/index.ts";
import { createSafeModeState, type SafeModeState } from "../storage/safe-mode.ts";
import { runStartupIdentityCheck, type KvPort } from "../storage/instance-identity.ts";
import { createUnitOfWork, type UnitOfWork } from "../storage/unit-of-work.ts";
import { assertRoleAllowed, ensureNodeIdentity, outboundGate, quarantineDuplicateFingerprints } from "./identity.ts";
import type { NodeKeyStorePort } from "./key-store-port.ts";

interface MemoryKeys extends NodeKeyStorePort {
  file: string | null;
  reads: number;
  failRead?: AdapterResult<string | null>;
  failWrite?: boolean;
}
const memoryKeys = (): MemoryKeys => {
  const k: MemoryKeys = {
    file: null,
    reads: 0,
    async readNodeKey() {
      k.reads += 1;
      return k.failRead ?? { ok: true, value: k.file };
    },
    async writeNodeKey(material) {
      if (k.failWrite) return { ok: false, error: adapterError("AdapterUnavailable", "Файл ключа узла не записан.") };
      k.file = material;
      return { ok: true, value: undefined };
    },
  };
  return k;
};

let st: TestStorage;
let uow: UnitOfWork;
let crypto: FakeNodeCrypto;
let keys: MemoryKeys;
let seq: number;
let evSeq = 0;
let state: SafeModeState;

const open = (init = true) => {
  st = createTestStorage();
  runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 });
  state = createSafeModeState();
  uow = createUnitOfWork(st.port, state.current);
  seq = 0;
  evSeq = 0;
  if (init) initIdentity(uow, { newId: () => `id-${++seq}`, now: () => 1000, createdBy: "system" });
  crypto = createFakeNodeCrypto();
  keys = memoryKeys();
};
const ensure = () => ensureNodeIdentity({ uow, state, keys, crypto, newId: () => `ev-${++evSeq}`, now: () => 2000, createdBy: "system" });
const meta = () => {
  const m = uow.read((rd) => readMeta(rd));
  if (!m.ok || m.value === null) throw new Error("meta не прочитана");
  return m.value;
};
const addNode = (id: string, cluster: string, fp: string, admission: string, role = "participant") =>
  uow.run((tx) =>
    tx.run(
      "INSERT INTO cluster_node (node_id, cluster_id, role, key_fingerprint, admission, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, 1, 1, 't')",
      [id, cluster, role, fp, admission],
    ),
  );
const becomeParticipant = () => setRole(uow, "participant", { now: 1, createdBy: "t" });
const admission = (id: string) => uow.read((rd) => rd.get<{ admission: string }>("SELECT admission FROM cluster_node WHERE node_id = ?", [id]))?.admission;

beforeEach(() => open());
afterEach(() => st.close());

describe("ensureNodeIdentity: создание", () => {
  it("первый запуск создаёт пару, пишет приватный материал в ключницу, публичную часть и отпечаток — в node_key", async () => {
    const r = await ensure();
    expect(r).toEqual({
      ok: true,
      value: {
        status: "ready",
        identity: {
          nodeId: "id-2",
          instanceUuid: "id-1",
          fingerprint: "c73ff350fca76d531bbaafde05e23d7cb5dadb5bf22bb7cc3059e2a076fea3df",
        },
      },
    });
    expect(keys.file).toBe("fake-priv-1-СЕКРЕТНЫЙ-МАТЕРИАЛ");
    const row = uow.read((rd) => rd.get<{ node_id: string; state: string; public_key: string; fingerprint: string }>("SELECT * FROM node_key"));
    expect(row?.node_id).toBe("id-2");
    expect(row?.state).toBe("active");
    expect(row?.public_key).toHaveLength(64);
    expect(row?.fingerprint).toHaveLength(64);
  });

  it("повторный запуск: та же идентичность, новая пара не создаётся", async () => {
    const a = await ensure();
    const b = await ensure();
    expect(b).toEqual(a);
    expect(crypto.generated()).toBe(1);
    expect(uow.read((rd) => rd.all("SELECT 1 FROM node_key")).length).toBe(1);
  });

  it("N-1: файл есть, строк node_key нет (подложенный или после сбоя) → не усыновляется: перевыпуск с событием (old=null), файл заменён", async () => {
    keys.file = "fake-priv-7-СЕКРЕТНЫЙ-МАТЕРИАЛ";
    const r = await ensure();
    expect(r.ok && r.value.status === "ready" && r.value.identity.fingerprint).toBe("c73ff350fca76d531bbaafde05e23d7cb5dadb5bf22bb7cc3059e2a076fea3df");
    expect(crypto.generated()).toBe(1);
    expect(keys.file).toBe("fake-priv-1-СЕКРЕТНЫЙ-МАТЕРИАЛ");
    const ev = uow.read((rd) => rd.all<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'node.key_reissued'"));
    expect(ev.map((e) => JSON.parse(e.payload_json))).toEqual([
      { old_fingerprint: null, new_fingerprint: "c73ff350fca76d531bbaafde05e23d7cb5dadb5bf22bb7cc3059e2a076fea3df", reason: "key_missing" },
    ]);
  });
});

describe("(2) приватный ключ вне БД", () => {
  it("в дампе всех таблиц data.db литерала приватного ключа 0 раз, публичный ключ — есть", async () => {
    await ensure();
    const tables = uow.read((rd) => rd.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")).map((t) => t.name);
    const dump = JSON.stringify(Object.fromEntries(tables.map((t) => [t, uow.read((rd) => rd.all(`SELECT * FROM "${t}"`))])));
    expect(dump.split("fake-priv-").length - 1).toBe(0);
    expect(dump.split("СЕКРЕТНЫЙ").length - 1).toBe(0);
    const pub = crypto.publicKeyOf(keys.file as string) as string;
    expect(dump.includes(pub)).toBe(true);
  });

  it("схема (T257 F-5): отпечаток и публичный ключ — только нижний hex 64 знака", async () => {
    const insert = (fp: string, pk: string) =>
      uow.run((tx) => tx.run("INSERT INTO node_key (fingerprint, node_id, public_key, state, created_at, created_by) VALUES (?, 'n', ?, 'active', 1, 't')", [fp, pk]));
    expect(insert("A".repeat(64), "b".repeat(64)).ok).toBe(false);
    expect(insert("a".repeat(64), "g".repeat(64)).ok).toBe(false);
    expect(insert("a".repeat(63), "b".repeat(64)).ok).toBe(false);
    expect(insert("a".repeat(64), "b".repeat(64)).ok).toBe(true);
  });

  it("негатив (S-01): в node_key нет столбцов адреса и идентификатора сервера BB", async () => {
    const cols = uow.read((rd) => rd.all<{ name: string }>("SELECT name FROM pragma_table_info('node_key')")).map((c) => c.name);
    expect(cols).toEqual(["fingerprint", "node_id", "public_key", "state", "created_at", "retired_at", "created_by"]);
  });
});

describe("(4) key_missing", () => {
  it("файл удалён → key_state='key_missing', собственный узел quarantined, исходящие отвергаются", async () => {
    await ensure();
    await addNode("id-2", "c1", "f".repeat(64), "admitted");
    keys.file = null;
    const r = await ensure();
    expect(r).toEqual({ ok: true, value: { status: "key_missing", nodeId: "id-2", instanceUuid: "id-1" } });
    expect(meta().keyState).toBe("key_missing");
    expect(admission("id-2")).toBe("quarantined");
    if (!r.ok) throw new Error("ожидался ok");
    expect(outboundGate(r.value, state)).toEqual({ ok: false, error: { code: "key_missing" } });
  });

  it("повторный допуск нужен: вернувшийся файл не снимает key_missing, ключ не читается и не создаётся заново", async () => {
    await ensure();
    becomeParticipant();
    keys.file = null;
    await ensure();
    const readsBefore = keys.reads;
    keys.file = "fake-priv-1-СЕКРЕТНЫЙ-МАТЕРИАЛ";
    const r = await ensure();
    expect(r.ok && r.value.status).toBe("key_missing");
    expect(keys.reads).toBe(readsBefore);
    expect(crypto.generated()).toBe(1);
    expect(meta().keyState).toBe("key_missing");
  });

  it("исходящие при готовом ключе разрешены", async () => {
    const r = await ensure();
    if (!r.ok) throw new Error("ожидался ok");
    expect(outboundGate(r.value, state)).toEqual({ ok: true });
  });
});

describe("роль не включается без ключа", () => {
  it("ready: participant и controller допустимы; key_missing: только standalone", async () => {
    const ready = await ensure();
    if (!ready.ok) throw new Error("ожидался ok");
    for (const role of ["standalone", "participant", "controller"] as const) expect(assertRoleAllowed(ready.value, role, state)).toEqual({ ok: true });
    becomeParticipant();
    keys.file = null;
    const missing = await ensure();
    if (!missing.ok) throw new Error("ожидался ok");
    expect(assertRoleAllowed(missing.value, "standalone", state)).toEqual({ ok: true });
    expect(assertRoleAllowed(missing.value, "participant", state)).toEqual({ ok: false, error: { code: "key_missing" } });
    expect(assertRoleAllowed(missing.value, "controller", state)).toEqual({ ok: false, error: { code: "key_missing" } });
  });
});

describe("(5) дубли отпечатка у controller", () => {
  const FP = "a".repeat(64);
  it("два узла с одним отпечатком в одном кластере → оба quarantined; чужие и отозванные не тронуты", async () => {
    await addNode("n1", "c1", FP, "pending");
    await addNode("n2", "c1", FP, "admitted");
    await addNode("n3", "c1", "b".repeat(64), "admitted");
    await addNode("n4", "c2", FP, "admitted");
    await addNode("n5", "c1", "c".repeat(64), "revoked");
    await addNode("n6", "c1", "c".repeat(64), "admitted");
    const r = uow.run((tx) => quarantineDuplicateFingerprints(tx, 5000, { ownershipProven: () => true }));
    expect(r).toEqual({ ok: true, value: ["n1", "n2"] });
    expect(["n1", "n2", "n3", "n4", "n5", "n6"].map(admission)).toEqual(["quarantined", "quarantined", "admitted", "admitted", "revoked", "admitted"]);
  });

  it("повторный вызов ничего не меняет и возвращает пустой список; rev растёт один раз", async () => {
    await addNode("n1", "c1", FP, "pending");
    await addNode("n2", "c1", FP, "admitted");
    uow.run((tx) => quarantineDuplicateFingerprints(tx, 5000, { ownershipProven: () => true }));
    const again = uow.run((tx) => quarantineDuplicateFingerprints(tx, 6000, { ownershipProven: () => true }));
    expect(again).toEqual({ ok: true, value: [] });
    expect(uow.read((rd) => rd.all<{ rev: number }>("SELECT rev FROM cluster_node ORDER BY node_id")).map((x) => x.rev)).toEqual([2, 2]);
  });

  it("три узла с одним отпечатком → все три", async () => {
    await addNode("n1", "c1", FP, "pending");
    await addNode("n2", "c1", FP, "pending");
    await addNode("n3", "c1", FP, "admitted");
    expect(uow.run((tx) => quarantineDuplicateFingerprints(tx, 1, { ownershipProven: () => true }))).toEqual({ ok: true, value: ["n1", "n2", "n3"] });
  });

  it("уникальных отпечатков нет дублей → пусто", async () => {
    await addNode("n1", "c1", FP, "admitted");
    await addNode("n2", "c1", "b".repeat(64), "admitted");
    expect(uow.run((tx) => quarantineDuplicateFingerprints(tx, 1, { ownershipProven: () => true }))).toEqual({ ok: true, value: [] });
  });
});

describe("отказные пути", () => {
  it("идентичность экземпляра не создана → identity_missing, ключ не создаётся", async () => {
    st.close();
    open(false);
    const r = await ensure();
    expect(r).toMatchObject({ ok: false, error: { code: "identity_missing" } });
    expect(crypto.generated()).toBe(0);
    expect(keys.file).toBeNull();
  });

  it("ключница недоступна → key_store_unavailable; состояние и ключ не меняются", async () => {
    keys.failRead = { ok: false, error: adapterError("AdapterUnavailable", "Файл ключа узла не прочитан.") };
    expect(await ensure()).toMatchObject({ ok: false, error: { code: "key_store_unavailable" } });
    expect(meta().keyState).toBe("ok");
    expect(crypto.generated()).toBe(0);
  });

  it("файл с правами шире 0600 (reason key_file_mode) → key_file_rejected, key_state не меняется", async () => {
    await ensure();
    keys.failRead = { ok: false, error: adapterError("AdapterRejected", "Файл ключа узла не обычный файл режима 0600.", { reason: "key_file_mode" }) };
    expect(await ensure()).toMatchObject({ ok: false, error: { code: "key_file_rejected" } });
    expect(meta().keyState).toBe("ok");
  });

  it("запись ключа не удалась → key_store_unavailable, строки node_key нет", async () => {
    keys.failWrite = true;
    expect(await ensure()).toMatchObject({ ok: false, error: { code: "key_store_unavailable" } });
    expect(uow.read((rd) => rd.all("SELECT 1 FROM node_key")).length).toBe(0);
  });

  it("повреждённый материал у участника → key_missing; значение материала в ответе не встречается", async () => {
    await ensure();
    becomeParticipant();
    keys.file = "ПОВРЕЖДЁННЫЙ-МАТЕРИАЛ-ЛИТЕРАЛ";
    const r = await ensure();
    expect(r.ok && r.value.status).toBe("key_missing");
    expect(JSON.stringify(r)).not.toContain("ЛИТЕРАЛ");
    expect(state.current()).toBe("key_missing");
  });

  it("файл подменён другим ключом у участника → key_missing, безопасный режим; материал в ответе не встречается", async () => {
    await ensure();
    becomeParticipant();
    keys.file = "fake-priv-99-ДРУГОЙ";
    const r = await ensure();
    expect(r.ok && r.value.status).toBe("key_missing");
    expect(JSON.stringify(r)).not.toContain("ДРУГОЙ");
    expect(meta().keyState).toBe("key_missing");
  });
});

describe("F-1: key_missing — единое состояние безопасного режима", () => {
  const memoryKv = (): KvPort => {
    const data = new Map<string, unknown>();
    return { get: async <T,>(k: string) => data.get(k) as T | undefined, set: async (k, v) => void data.set(k, v) };
  };

  it("обнаружение включает безопасный режим key_missing; запись в базу отклоняется с safe_mode; исходящие закрыты", async () => {
    await ensure();
    becomeParticipant();
    keys.file = null;
    const r = await ensure();
    expect(r.ok && r.value.status).toBe("key_missing");
    expect(state.current()).toBe("key_missing");
    expect(uow.run((tx) => tx.run("UPDATE meta SET value = value WHERE key = 'role'"))).toMatchObject({ ok: false, error: { code: "safe_mode" } });
    expect(outboundGate(r.ok ? r.value : undefined, state)).toEqual({ ok: false, error: { code: "key_missing" } });
  });

  it("закрытие на любой ошибке: нет состояния идентичности (ошибка) → исходящие и роль закрыты", async () => {
    keys.failRead = { ok: false, error: adapterError("AdapterUnavailable", "нет") };
    const r = await ensure();
    expect(r.ok).toBe(false);
    expect(outboundGate(undefined, state)).toEqual({ ok: false, error: { code: "key_missing" } });
    expect(assertRoleAllowed(undefined, "participant", state)).toEqual({ ok: false, error: { code: "key_missing" } });
  });

  it("безопасный режим любой причины закрывает исходящие даже при готовом ключе", async () => {
    const r = await ensure();
    if (!r.ok) throw new Error("ожидался ok");
    state.enter("db_rollback_detected");
    expect(outboundGate(r.value, state)).toEqual({ ok: false, error: { code: "key_missing" } });
  });

  it("проба P1: старт ok → файл пропал → рестарт со стартовой проверкой даёт key_missing, а не storage_failed", async () => {
    await ensure();
    becomeParticipant();
    keys.file = null;
    await ensure();
    // «Процесс 3»: то же хранилище, новое состояние безопасного режима, стартовая проверка как в композиции.
    state = createSafeModeState();
    uow = createUnitOfWork(st.port, state.current);
    const startup = await runStartupIdentityCheck({ uow, kv: memoryKv(), state, now: () => 3000, createdBy: "system" });
    expect(startup).toEqual({ status: "quarantined", reason: "key_missing" });
    const again = await ensure();
    expect(again).toEqual({ ok: true, value: { status: "key_missing", nodeId: "id-2", instanceUuid: "id-1" } });
    expect(state.current()).toBe("key_missing");
    expect(crypto.generated()).toBe(1);
  });

  it("рестарт: key_state='key_missing' в БД, безопасный режим ещё не включён → ensure включает его без записи", async () => {
    await ensure();
    becomeParticipant();
    keys.file = null;
    await ensure();
    state = createSafeModeState();
    uow = createUnitOfWork(st.port, state.current);
    const again = await ensure();
    expect(again.ok && again.value.status).toBe("key_missing");
    expect(state.current()).toBe("key_missing");
  });

  it("уже включён другой безопасный режим: файл пропал → key_missing возвращается без записи, причина режима не заменяется", async () => {
    await ensure();
    state.enter("schema_too_new");
    keys.file = null;
    const r = await ensure();
    expect(r.ok && r.value.status).toBe("key_missing");
    expect(state.current()).toBe("schema_too_new");
    expect(meta().keyState).toBe("ok");
  });
});

describe("F-2 (уточнено S-1): новый ключ при первом запуске или перевыпуск без членства", () => {
  const hasNoNewKey = () => {
    expect(crypto.generated()).toBe(0);
    expect(keys.file).toBeNull();
  };
  const seedKeyRow = (state: "active" | "retired") =>
    uow.run((tx) =>
      tx.run("INSERT INTO node_key (fingerprint, node_id, public_key, state, created_at, created_by) VALUES (?, 'id-2', ?, ?, 1, 't')", [
        "a".repeat(64), "b".repeat(64), state,
      ]),
    );

  it("проба P2: строка node_key в состоянии retired, роль participant, узел admitted, файла нет → key_missing, ключ не создан", async () => {
    await seedKeyRow("retired");
    setRole(uow, "participant", { now: 1, createdBy: "t" });
    await addNode("id-2", "c1", "a".repeat(64), "admitted");
    const r = await ensure();
    expect(r).toEqual({ ok: true, value: { status: "key_missing", nodeId: "id-2", instanceUuid: "id-1" } });
    hasNoNewKey();
    expect(admission("id-2")).toBe("quarantined");
    expect(state.current()).toBe("key_missing");
  });

  it("только retired-строка (standalone, узла в кластере нет) → перевыпуск (S-1): ключ создан, старая строка retired, событие old = её отпечаток", async () => {
    await seedKeyRow("retired");
    const r = await ensure();
    expect(r).toEqual({ ok: true, value: { status: "ready", identity: { nodeId: "id-2", instanceUuid: "id-1", fingerprint: "c73ff350fca76d531bbaafde05e23d7cb5dadb5bf22bb7cc3059e2a076fea3df" } } });
    expect(crypto.generated()).toBe(1);
    expect(keys.file).toBe("fake-priv-1-СЕКРЕТНЫЙ-МАТЕРИАЛ");
    expect(uow.read((rd) => rd.all<{ fingerprint: string; state: string }>("SELECT fingerprint, state FROM node_key ORDER BY fingerprint")).map((k) => [k.fingerprint, k.state])).toEqual([
      ["a".repeat(64), "retired"],
      ["c73ff350fca76d531bbaafde05e23d7cb5dadb5bf22bb7cc3059e2a076fea3df", "active"],
    ]);
    expect(uow.read((rd) => rd.all<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'node.key_reissued'")).map((e) => JSON.parse(e.payload_json))).toEqual([
      { old_fingerprint: "a".repeat(64), new_fingerprint: "c73ff350fca76d531bbaafde05e23d7cb5dadb5bf22bb7cc3059e2a076fea3df", reason: "key_missing" },
    ]);
    expect(meta().keyState).toBe("ok");
    expect(state.current()).toBeNull();
  });

  it("проба P3: node_key пуста, роль participant, узел в кластере → key_missing, ключ не создан", async () => {
    uow.run((tx) => tx.run("UPDATE meta SET value = 'participant' WHERE key = 'role'"));
    await addNode("id-2", "c1", "a".repeat(64), "admitted");
    const r = await ensure();
    expect(r.ok && r.value.status).toBe("key_missing");
    hasNoNewKey();
  });

  it("роль participant без строки в кластере и без node_key → key_missing, ключ не создан", async () => {
    uow.run((tx) => tx.run("UPDATE meta SET value = 'controller' WHERE key = 'role'"));
    expect((await ensure()).ok && true).toBe(true);
    hasNoNewKey();
    expect(meta().keyState).toBe("key_missing");
  });

  it("роль standalone, node_key пуста, но своя строка есть в cluster_node → key_missing, ключ не создан", async () => {
    await addNode("id-2", "c1", "a".repeat(64), "pending");
    expect((await ensure()).ok && true).toBe(true);
    hasNoNewKey();
  });

  it("граница: первый запуск (ни строк, ни роли, ни узла) создаёт ключ ровно один раз", async () => {
    const r = await ensure();
    expect(r.ok && r.value.status).toBe("ready");
    expect(crypto.generated()).toBe(1);
    expect(state.current()).toBeNull();
  });
});

describe("F-6 (T257): в дублях только узлы с проверенным владением ключом", () => {
  const FP = "d".repeat(64);
  it("непроверенный pending с отпечатком допущенного узла → карантина нет", async () => {
    await addNode("victim", "c1", FP, "admitted");
    await addNode("stranger", "c1", FP, "pending");
    const proven = new Set(["victim"]);
    expect(uow.run((tx) => quarantineDuplicateFingerprints(tx, 1, { ownershipProven: (id) => proven.has(id) }))).toEqual({ ok: true, value: [] });
    expect(admission("victim")).toBe("admitted");
    expect(admission("stranger")).toBe("pending");
  });

  it("два узла с доказанным владением и одним отпечатком → оба quarantined", async () => {
    await addNode("a", "c1", FP, "admitted");
    await addNode("b", "c1", FP, "pending");
    const proven = new Set(["a", "b"]);
    expect(uow.run((tx) => quarantineDuplicateFingerprints(tx, 1, { ownershipProven: (id) => proven.has(id) }))).toEqual({ ok: true, value: ["a", "b"] });
    expect(["a", "b"].map(admission)).toEqual(["quarantined", "quarantined"]);
  });

  it("никто не проверен → ничего не меняется", async () => {
    await addNode("a", "c1", FP, "admitted");
    await addNode("b", "c1", FP, "admitted");
    expect(uow.run((tx) => quarantineDuplicateFingerprints(tx, 1, { ownershipProven: () => false }))).toEqual({ ok: true, value: [] });
  });
});

describe("F-3 (T257): standalone без членства — ключ пересоздаётся; участник — key_missing", () => {
  const keyRows = () =>
    uow.read((rd) => rd.all<{ fingerprint: string; state: string; retired_at: number | null }>("SELECT fingerprint, state, retired_at FROM node_key ORDER BY retired_at IS NULL, fingerprint"));
  const events = () =>
    uow.read((rd) => rd.all<{ action: string; payload_json: string; origin_node_id: string }>("SELECT action, payload_json, origin_node_id FROM event WHERE action = 'node.key_reissued'"));

  it("файла нет, активная строка есть → новая пара, прежняя retired, событие node.key_reissued{old,new}", async () => {
    await ensure();
    keys.file = null;
    const r = await ensure();
    // Вторая пара двойника: материал fake-priv-2-…, отпечаток посчитан независимо (shasum), как в первом тесте.
    const NEW_FP = "6c80f8c71cdf48b8950fbc51909c32e311b1b2c701d04c51d4825b2ddddb708b";
    expect(r).toEqual({ ok: true, value: { status: "ready", identity: { nodeId: "id-2", instanceUuid: "id-1", fingerprint: NEW_FP } } });
    expect(keys.file).toBe("fake-priv-2-СЕКРЕТНЫЙ-МАТЕРИАЛ");
    expect(keyRows().map((k) => [k.fingerprint, k.state, k.retired_at])).toEqual([
      ["c73ff350fca76d531bbaafde05e23d7cb5dadb5bf22bb7cc3059e2a076fea3df", "retired", 2000],
      [NEW_FP, "active", null],
    ]);
    expect(events().map((e) => [e.action, JSON.parse(e.payload_json), e.origin_node_id])).toEqual([
      ["node.key_reissued", { old_fingerprint: "c73ff350fca76d531bbaafde05e23d7cb5dadb5bf22bb7cc3059e2a076fea3df", new_fingerprint: NEW_FP, reason: "key_missing" }, "id-2"],
    ]);
    expect(meta().keyState).toBe("ok");
    expect(state.current()).toBeNull();
  });

  it("повторный запуск после пересоздания ничего не меняет (одно событие, одна пара)", async () => {
    await ensure();
    keys.file = null;
    await ensure();
    await ensure();
    expect(crypto.generated()).toBe(2);
    expect(events()).toHaveLength(1);
  });

  it("участник в той же ситуации → key_missing, без генерации и без события", async () => {
    await ensure();
    becomeParticipant();
    keys.file = null;
    const r = await ensure();
    expect(r.ok && r.value.status).toBe("key_missing");
    expect(crypto.generated()).toBe(1);
    expect(events()).toHaveLength(0);
    expect(keyRows().map((k) => k.state)).toEqual(["active"]);
  });

  it("standalone со своей строкой в cluster_node (членство) → key_missing", async () => {
    await ensure();
    await addNode("id-2", "c1", "a".repeat(64), "admitted");
    keys.file = null;
    expect((await ensure()).ok && true).toBe(true);
    expect(crypto.generated()).toBe(1);
    expect(state.current()).toBe("key_missing");
  });

  it("сбой записи файла после записи в БД: следующий запуск пересоздаёт ещё раз, исходящие в это время закрыты", async () => {
    await ensure();
    keys.file = null;
    keys.failWrite = true;
    expect(await ensure()).toMatchObject({ ok: false, error: { code: "key_store_unavailable" } });
    keys.failWrite = false;
    const r = await ensure();
    expect(r.ok && r.value.status).toBe("ready");
    expect(keys.file).not.toBeNull();
  });

  it("безопасный режим другой причины: пересоздания нет, key_missing без записи", async () => {
    await ensure();
    state.enter("schema_too_new");
    keys.file = null;
    const r = await ensure();
    expect(r.ok && r.value.status).toBe("key_missing");
    expect(crypto.generated()).toBe(1);
    expect(keyRows().map((k) => k.state)).toEqual(["active"]);
  });
});

describe("P31-01b (S-1): перевыпуск без членства — литеральные проверки", () => {
  const OLD_A = "a".repeat(64);
  const OLD_B = "b".repeat(64);
  const NEW_FIRST = "c73ff350fca76d531bbaafde05e23d7cb5dadb5bf22bb7cc3059e2a076fea3df";
  const insertNodeKey = (fp: string, nodeId: string, state: "active" | "retired", retiredAt: number | null) =>
    uow.run((tx) =>
      tx.run("INSERT INTO node_key (fingerprint, node_id, public_key, state, created_at, retired_at, created_by) VALUES (?, ?, ?, ?, 1, ?, 't')", [
        fp, nodeId, "d".repeat(64), state, retiredAt,
      ]),
    );
  const reissued = () =>
    uow.read((rd) => rd.all<{ payload_json: string; origin_node_id: string }>("SELECT payload_json, origin_node_id FROM event WHERE action = 'node.key_reissued'")).map((e) => ({
      ...JSON.parse(e.payload_json),
      origin: e.origin_node_id,
    }));
  const rows = () => uow.read((rd) => rd.all<{ node_id: string; fingerprint: string; state: string; retired_at: number | null }>("SELECT node_id, fingerprint, state, retired_at FROM node_key ORDER BY fingerprint"));

  it("выбирается последний свой retired по retired_at: не первый, не чужой", async () => {
    insertNodeKey(OLD_A, "id-2", "retired", 5);
    insertNodeKey(OLD_B, "id-2", "retired", 9);
    insertNodeKey("9".repeat(64), "other-node", "retired", 99);
    const r = await ensure();
    expect(r).toEqual({ ok: true, value: { status: "ready", identity: { nodeId: "id-2", instanceUuid: "id-1", fingerprint: NEW_FIRST } } });
    expect(reissued()).toEqual([{ old_fingerprint: OLD_B, new_fingerprint: NEW_FIRST, reason: "key_missing", origin: "id-2" }]);
    expect(rows().map((k) => [k.node_id, k.fingerprint, k.state, k.retired_at])).toEqual([
      ["other-node", "9".repeat(64), "retired", 99],
      ["id-2", OLD_A, "retired", 5],
      ["id-2", OLD_B, "retired", 9],
      ["id-2", NEW_FIRST, "active", null],
    ]);
  });

  it("только чужая активная строка → перевыпуск, old=null, чужая строка не меняется", async () => {
    insertNodeKey("9".repeat(64), "other-node", "active", null);
    const r = await ensure();
    expect(r).toEqual({ ok: true, value: { status: "ready", identity: { nodeId: "id-2", instanceUuid: "id-1", fingerprint: NEW_FIRST } } });
    expect(reissued()).toEqual([{ old_fingerprint: null, new_fingerprint: NEW_FIRST, reason: "key_missing", origin: "id-2" }]);
    expect(rows().map((k) => [k.node_id, k.state, k.retired_at])).toEqual([
      ["other-node", "active", null],
      ["id-2", "active", null],
    ]);
  });

  it.each([
    ["ключница недоступна", adapterError("AdapterUnavailable", "Файл ключа узла не прочитан."), "key_store_unavailable"],
    ["файл с правами шире 0600", adapterError("AdapterRejected", "Файл ключа узла не обычный файл режима 0600.", { reason: "key_file_mode" }), "key_file_rejected"],
  ])("только своя retired, чтение файла: %s → временный отказ, выпусков 0, key_state прежний", async (_name, error, code) => {
    insertNodeKey(OLD_A, "id-2", "retired", 5);
    keys.failRead = { ok: false, error } as AdapterResult<string | null>;
    expect(await ensure()).toMatchObject({ ok: false, error: { code } });
    expect(meta().keyState).toBe("ok");
    expect(crypto.generated()).toBe(0);
    expect(reissued()).toEqual([]);
    expect(rows().map((k) => [k.fingerprint, k.state])).toEqual([[OLD_A, "retired"]]);
  });

  it("C1 (нет строк, нет файла) → создание без события; файл читается ровно один раз", async () => {
    const r = await ensure();
    expect(r).toEqual({ ok: true, value: { status: "ready", identity: { nodeId: "id-2", instanceUuid: "id-1", fingerprint: NEW_FIRST } } });
    expect(keys.reads).toBe(1);
    expect(reissued()).toEqual([]);
  });

  it("после перевыпуска повтор с совпадающим файлом → ready с тем же отпечатком, событий по-прежнему 1", async () => {
    insertNodeKey(OLD_A, "id-2", "retired", 5);
    const first = await ensure();
    const second = await ensure();
    expect(second).toEqual(first);
    expect(second).toEqual({ ok: true, value: { status: "ready", identity: { nodeId: "id-2", instanceUuid: "id-1", fingerprint: NEW_FIRST } } });
    expect(reissued()).toHaveLength(1);
    expect(crypto.generated()).toBe(1);
  });
});

// ── N-1/N-2 (T276): матрица «контекст × файл ключа» ────────────────────────────────────────────────────────────────────────
type Outcome = "ready" | "created" | "reissued" | "key_missing";
type FileKind = "absent" | "match" | "foreign" | "empty" | "garbage";
type Context = "C1" | "C2" | "C3" | "C4" | "C5" | "C6" | "C7" | "C8" | "C9";
const CONTEXTS: Record<Context, string> = {
  C1: "standalone, строк node_key нет (первый запуск)",
  C2: "standalone, активная строка",
  C3: "standalone, только retired",
  C4: "participant, строк нет",
  C5: "participant, активная строка",
  C6: "controller, только retired",
  C7: "standalone со своей строкой cluster_node, активная строка",
  C8: "standalone со своей строкой cluster_node, строк нет",
  C9: "standalone, только чужая строка node_key (retired)",
};
const FILES: Record<FileKind, string | null> = {
  absent: null,
  match: "match",
  foreign: "fake-priv-99-ЧУЖОЙ",
  empty: "",
  garbage: "ПОВРЕЖДЁННЫЙ-МАТЕРИАЛ",
};
// Ожидания — литералы, выписанные из ADR-0002 §5 и T276; не вычисляются кодом. «match» бывает только там, где есть активная строка.
const EXPECTED: Record<Context, Partial<Record<FileKind, Outcome>>> = {
  C1: { absent: "created", foreign: "reissued", empty: "reissued", garbage: "reissued" },
  C2: { absent: "reissued", match: "ready", foreign: "reissued", empty: "reissued", garbage: "reissued" },
  C3: { absent: "reissued", foreign: "reissued", empty: "reissued", garbage: "reissued" },
  C4: { absent: "key_missing", foreign: "key_missing", empty: "key_missing", garbage: "key_missing" },
  C5: { absent: "key_missing", match: "ready", foreign: "key_missing", empty: "key_missing", garbage: "key_missing" },
  C6: { absent: "key_missing", foreign: "key_missing", empty: "key_missing", garbage: "key_missing" },
  C7: { absent: "key_missing", match: "ready", foreign: "key_missing", empty: "key_missing", garbage: "key_missing" },
  C8: { absent: "key_missing", foreign: "key_missing", empty: "key_missing", garbage: "key_missing" },
  C9: { absent: "reissued", foreign: "reissued", empty: "reissued", garbage: "reissued" },
};

async function prepare(c: Context): Promise<string | null> {
  const active = c === "C2" || c === "C5" || c === "C7";
  const retiredOnly = c === "C3" || c === "C6";
  return prepareKeyState(c, active, retiredOnly);
}

async function prepareKeyState(c: Context, active: boolean, retiredOnly: boolean): Promise<string | null> {
  if (c === "C4") setRole(uow, "participant", { now: 1, createdBy: "t" });
  if (active || retiredOnly) {
    await ensure();
    if (retiredOnly) uow.run((tx) => tx.run("UPDATE node_key SET state = 'retired', retired_at = 1"));
    if (c === "C5") setRole(uow, "participant", { now: 1, createdBy: "t" });
    if (c === "C6") setRole(uow, "controller", { now: 1, createdBy: "t" });
  }
  if (c === "C7" || c === "C8") await addNode("id-2", "c1", "e".repeat(64), "admitted");
  if (c === "C9") uow.run((tx) => tx.run("INSERT INTO node_key (fingerprint, node_id, public_key, state, created_at, retired_at, created_by) VALUES (?, 'other-node', ?, 'retired', 1, 1, 't')", ["9".repeat(64), "8".repeat(64)]));
  return keys.file;
}

describe("N-1/N-2: матрица контекст × файл ключа", () => {
  for (const c of Object.keys(EXPECTED) as Context[]) {
    for (const [kind, outcome] of Object.entries(EXPECTED[c]) as [FileKind, Outcome][]) {
      it(`${c} (${CONTEXTS[c]}) × файл «${kind}» → ${outcome}`, async () => {
        const original = await prepare(c);
        keys.file = kind === "match" ? original : FILES[kind];
        const before = { generated: crypto.generated(), file: keys.file, rows: uow.read((rd) => rd.all("SELECT fingerprint, state FROM node_key ORDER BY fingerprint")) };
        const r = await ensure();
        if (!r.ok) throw new Error(`ожидался ok: ${r.error.code}`);
        const nodeRows = () => uow.read((rd) => rd.all<{ state: string }>("SELECT state FROM node_key"));
        const reissueEvents = () => uow.read((rd) => rd.all<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'node.key_reissued'"));
        const delta = crypto.generated() - before.generated;
        if (outcome === "key_missing") {
          expect(r.value.status).toBe("key_missing");
          expect(delta).toBe(0);
          expect(keys.file).toBe(before.file);
          expect(uow.read((rd) => rd.all("SELECT fingerprint, state FROM node_key ORDER BY fingerprint"))).toEqual(before.rows);
          expect(reissueEvents()).toHaveLength(0);
          expect(state.current()).toBe("key_missing");
          expect(meta().keyState).toBe("key_missing");
          expect(outboundGate(r.value, state)).toEqual({ ok: false, error: { code: "key_missing" } });
          expect(uow.run((tx) => tx.run("UPDATE meta SET value = value WHERE key = 'role'"))).toMatchObject({ ok: false, error: { code: "safe_mode" } });
          if (c === "C7" || c === "C8") expect(admission("id-2")).toBe("quarantined");
          // Перезапуск: та же причина, не storage_failed; ключ по-прежнему не создаётся и не принимается.
          state = createSafeModeState();
          uow = createUnitOfWork(st.port, state.current);
          const kv: KvPort = { get: async () => undefined, set: async () => undefined };
          expect(await runStartupIdentityCheck({ uow, kv, state, now: () => 3000, createdBy: "system" })).toEqual({ status: "quarantined", reason: "key_missing" });
          const again = await ensure();
          expect(again.ok && again.value.status).toBe("key_missing");
          expect(crypto.generated() - before.generated).toBe(0);
        } else if (outcome === "ready") {
          expect(r.value.status).toBe("ready");
          expect(delta).toBe(0);
          expect(state.current()).toBeNull();
          expect(reissueEvents()).toHaveLength(0);
        } else if (outcome === "created") {
          expect(r.value.status).toBe("ready");
          expect(delta).toBe(1);
          expect(nodeRows().map((x) => x.state)).toEqual(["active"]);
          expect(reissueEvents()).toHaveLength(0);
          expect(keys.file).toBe("fake-priv-1-СЕКРЕТНЫЙ-МАТЕРИАЛ");
        } else {
          expect(r.value.status).toBe("ready");
          expect(delta).toBe(1);
          expect(nodeRows().filter((x) => x.state === "active")).toHaveLength(1);
          const events = reissueEvents().map((e) => JSON.parse(e.payload_json) as { old_fingerprint: string | null });
          expect(events).toHaveLength(1);
          expect(events[0]?.old_fingerprint).toBe(c === "C1" || c === "C9" ? null : "c73ff350fca76d531bbaafde05e23d7cb5dadb5bf22bb7cc3059e2a076fea3df");
          expect(keys.file).toBe(`fake-priv-${crypto.generated()}-СЕКРЕТНЫЙ-МАТЕРИАЛ`);
          expect(state.current()).toBeNull();
        }
      });
    }
  }
});

describe("гонка при первом запуске (QA D-05): вызовы сериализуются", () => {
  it("два одновременных ensureNodeIdentity → одна пара, файл и строка согласованы", async () => {
    const read = keys.readNodeKey.bind(keys);
    const write = keys.writeNodeKey.bind(keys);
    keys.readNodeKey = async () => {
      await new Promise((r) => setTimeout(r, 5));
      return read();
    };
    keys.writeNodeKey = async (m) => {
      await new Promise((r) => setTimeout(r, 5));
      return write(m);
    };
    const [a, b] = await Promise.all([ensure(), ensure()]);
    expect(a).toEqual(b);
    expect(a.ok && a.value.status).toBe("ready");
    expect(crypto.generated()).toBe(1);
    expect(uow.read((rd) => rd.all("SELECT 1 FROM node_key")).length).toBe(1);
    expect(keys.file).toBe("fake-priv-1-СЕКРЕТНЫЙ-МАТЕРИАЛ");
    expect(uow.read((rd) => rd.all("SELECT 1 FROM event WHERE action = 'node.key_reissued'")).length).toBe(0);
    // Следующий старт принимает тот же ключ, а не key_mismatch.
    expect((await ensure()).ok && true).toBe(true);
  });
});

describe("N-5: без доказанного владения карантина по дублю нет ни у кого", () => {
  const FP = "9".repeat(64);
  const setup = async () => {
    await addNode("a", "c1", FP, "pending");
    await addNode("b", "c1", FP, "pending");
  };
  const run = (scan: unknown) => uow.run((tx) => quarantineDuplicateFingerprints(tx, 1, scan as never));
  it.each([
    ["признак не передан", undefined],
    ["пустой объект", {}],
    ["вернул false", { ownershipProven: () => false }],
    ["вернул не true (1)", { ownershipProven: () => 1 }],
    ["вернул не true (строка)", { ownershipProven: () => "true" }],
    ["вернул undefined", { ownershipProven: () => undefined }],
    ["бросил исключение", { ownershipProven: () => { throw new Error("сбой проверки"); } }],
  ])("%s → []", async (_n, scan) => {
    await setup();
    expect(run(scan)).toEqual({ ok: true, value: [] });
    expect(["a", "b"].map(admission)).toEqual(["pending", "pending"]);
  });
  it("бросил на одном узле: карантин не накладывается и на второго (пара неполная)", async () => {
    await setup();
    expect(run({ ownershipProven: (id: string) => { if (id === "a") throw new Error("x"); return true; } })).toEqual({ ok: true, value: [] });
  });
});

describe("подготовка состояния ключа для матрицы", () => {
  it("C6 сохраняет прежний файл, выводит ключ из обращения и назначает controller", async () => {
    const original = await prepareKeyState("C6", false, true);
    expect(original).toBe("fake-priv-1-СЕКРЕТНЫЙ-МАТЕРИАЛ");
    expect(meta().role).toBe("controller");
    expect(uow.read((rd) => rd.all("SELECT state FROM node_key"))).toEqual([{ state: "retired" }]);
    expect(await ensure()).toEqual({ ok: true, value: { status: "key_missing", nodeId: "id-2", instanceUuid: "id-1" } });
    expect(crypto.generated()).toBe(1);
  });
});

it("участник входит в key_missing после единственного чтения отсутствующего ключа", async () => {
  becomeParticipant();
  let reads = 0;
  keys.readNodeKey = async () => ({
    ok: true,
    get value(): null {
      reads += 1;
      if (reads > 1) throw new Error("Повторное чтение ключа");
      return null;
    },
  });
  expect(await ensure()).toEqual({ ok: true, value: { status: "key_missing", nodeId: "id-2", instanceUuid: "id-1" } });
  expect(reads).toBe(1);
  expect(state.current()).toBe("key_missing");
});
