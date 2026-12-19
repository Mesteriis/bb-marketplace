// P3A-07, проверки (1) и негативная: запись meta, роль, счётчик поколения.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "./unit-of-work.ts";
import { bumpPersistGen, putMeta, readMeta, setKeyState, setRole } from "./meta.ts";
import { initIdentity } from "./instance-identity.ts";

let st: TestStorage;
let uow: UnitOfWork;
let seq = 0;
const newId = () => `uuid-${++seq}`;
const deps = () => ({ newId, now: () => 1000, createdBy: "system" });

beforeEach(() => {
  seq = 0;
  st = createTestStorage();
  runMigrations({ port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 });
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
