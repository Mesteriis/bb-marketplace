// P6A-05, проверка (5): миграция 0321 — таблица отметок tool_grant_stale. NULL в ключе и обязательных столбцах — отказ, строк 0.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../migrate.ts";
import { MIGRATION_DEFS } from "./index.ts";
import { TOOL_GRANT_STALE_MIGRATION } from "./0321-tool-grant-stale.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";

// Выпущенные миграции до 0321. Выбор по номеру: набор не зависит от того, добавил ли интегратор строку 0321.
const BEFORE_0321 = MIGRATION_DEFS.filter((d) => ["0001", "0101", "0010", "0301", "0097", "0402"].includes(d.logical));

const COLUMNS = ["grant_id", "reason", "observed_hash", "at", "created_at", "updated_at", "created_by"] as const;
const GOOD = { grant_id: "g1", reason: "changed", observed_hash: "a".repeat(64), at: 1, created_at: 1, updated_at: 1, created_by: "mcp" };

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
});
afterEach(() => st.close());

const migrate = () => runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: [...BEFORE_0321, TOOL_GRANT_STALE_MIGRATION], now: () => 0 });
const tryInsert = (over: Record<string, unknown>): boolean => {
  const row = { ...GOOD, ...over };
  try {
    st.port.run(`INSERT INTO tool_grant_stale (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})`, COLUMNS.map((c) => row[c] as string | number | null));
    return true;
  } catch {
    return false;
  }
};
const rows = (): number => st.port.get<{ n: number }>("SELECT COUNT(*) AS n FROM tool_grant_stale")?.n ?? 0;
const columnsOf = (table: string) => st.port.all<{ name: string; type: string; notnull: number; pk: number }>(`PRAGMA table_info(${table})`).map((c) => [c.name, c.type, c.notnull, c.pk]);

describe("0321: определение миграции", () => {
  it("логический номер 0321, версия 7 (после шести выпущенных), группа additive", () => {
    expect([TOOL_GRANT_STALE_MIGRATION.logical, TOOL_GRANT_STALE_MIGRATION.version, TOOL_GRANT_STALE_MIGRATION.group]).toEqual(["0321", 7, "additive"]);
  });

  it("открывается поверх выпущенных миграций", () => {
    expect(migrate()).toEqual({ ok: true, value: { status: "ready", schemaVersion: 7 } });
  });

  it("колонки tool_grant после миграции такие же, как до неё", () => {
    expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: BEFORE_0321, now: () => 0 }).ok).toBe(true);
    const before = columnsOf("tool_grant");
    expect(before.length).toBeGreaterThan(0);
    migrate();
    expect(columnsOf("tool_grant")).toEqual(before);
  });
});

describe("0321: таблица отметок (README §2.4а)", () => {
  beforeEach(() => {
    migrate();
  });

  it("валидная отметка принимается", () => {
    expect(tryInsert({})).toBe(true);
    expect(rows()).toBe(1);
  });

  for (const column of ["grant_id", "reason", "at", "created_at", "updated_at", "created_by"] as const) {
    it(`NULL в ${column} отклоняется, строк 0`, () => {
      expect(tryInsert({ [column]: null })).toBe(false);
      expect(rows()).toBe(0);
    });
  }

  it("reason вне словаря changed | removed отклоняется, строк 0", () => {
    expect(tryInsert({ reason: "x" })).toBe(false);
    expect(rows()).toBe(0);
  });

  it("повтор grant_id отклоняется: одна отметка на право", () => {
    expect(tryInsert({})).toBe(true);
    expect(tryInsert({ at: 2 })).toBe(false);
    expect(rows()).toBe(1);
  });

  it("removed без observed_hash принимается", () => {
    expect(tryInsert({ reason: "removed", observed_hash: null })).toBe(true);
  });
});
