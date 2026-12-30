// P3D-11, проверка (5): миграция 0341 — реестр постоянных идентификаторов исполнителей. Строки только добавляются.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../migrate.ts";
import { MIGRATION_DEFS } from "./index.ts";
import { EXECUTOR_IDENTITY_MIGRATION } from "./0341-executor-identity.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";

// Выпущенные миграции до 0341 — по номерам: набор не зависит от того, добавил ли интегратор строку 0341.
const BEFORE_0341 = MIGRATION_DEFS.filter((d) => ["0001", "0101", "0010", "0301", "0097", "0402", "0321", "0011", "0012"].includes(d.logical));

const COLUMNS = ["actor_id", "key_kind", "subject_key", "created_at", "updated_at", "created_by"] as const;
const GOOD = { actor_id: "exec:x1", key_kind: "node_provider_model", subject_key: '["n1","claude-code","m1"]', created_at: 1, updated_at: 1, created_by: "owner" };

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
});
afterEach(() => st.close());

const migrate = () => runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: [...BEFORE_0341, EXECUTOR_IDENTITY_MIGRATION], now: () => 0 });
const insert = (over: Record<string, unknown> = {}, verb = "INSERT"): boolean => {
  const row = { ...GOOD, ...over };
  try {
    st.port.run(`${verb} INTO executor_identity (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})`, COLUMNS.map((c) => row[c] as string | number | null));
    return true;
  } catch {
    return false;
  }
};
const tried = (sql: string): boolean => {
  try {
    st.port.run(sql);
    return true;
  } catch {
    return false;
  }
};
const all = () => st.port.all("SELECT actor_id, subject_key, created_at FROM executor_identity");

describe("0341: определение миграции", () => {
  it("логический номер 0341, версия 10 (после девяти выпущенных), группа additive", () => {
    expect([EXECUTOR_IDENTITY_MIGRATION.logical, EXECUTOR_IDENTITY_MIGRATION.version, EXECUTOR_IDENTITY_MIGRATION.group]).toEqual(["0341", 10, "additive"]);
  });

  it("открывается поверх выпущенных миграций", () => {
    expect(migrate()).toEqual({ ok: true, value: { status: "ready", schemaVersion: 10 } });
  });
});

describe("0341: реестр (README §2.4а)", () => {
  const stored = [{ actor_id: "exec:x1", subject_key: '["n1","claude-code","m1"]', created_at: 1 }];
  beforeEach(() => {
    migrate();
    expect(insert()).toBe(true);
  });

  it.each(COLUMNS)("NULL в %s отклоняется, строк не прибавляется", (column) => {
    expect(insert({ actor_id: "exec:x2", subject_key: "k2", [column]: null })).toBe(false);
    expect(all()).toEqual(stored);
  });

  it("пустые идентификатор и ключ отклоняются", () => {
    expect([insert({ actor_id: "", subject_key: "k2" }), insert({ actor_id: "exec:x2", subject_key: "" })]).toEqual([false, false]);
    expect(all()).toEqual(stored);
  });

  it("второй исполнитель того же ключа и второй ключ того же идентификатора отклоняются", () => {
    expect([insert({ actor_id: "exec:x2" }), insert({ subject_key: "k2" })]).toEqual([false, false]);
    expect(all()).toEqual(stored);
  });

  it("строки не правятся, не удаляются и не замещаются", () => {
    expect([
      tried("UPDATE executor_identity SET subject_key = 'k2'"),
      tried("UPDATE executor_identity SET actor_id = 'exec:x2'"),
      tried("DELETE FROM executor_identity"),
      insert({ actor_id: "exec:x2" }, "INSERT OR REPLACE"),
      insert({ subject_key: "k2" }, "INSERT OR REPLACE"),
    ]).toEqual([false, false, false, false, false]);
    expect(all()).toEqual(stored);
  });
});
