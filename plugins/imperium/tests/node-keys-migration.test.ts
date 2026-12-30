// P31-01: миграция 0101 поверх базы версии 1 (созданной кодом интеграционной ветки до регистрации 0101).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations, type MigrationHost } from "../src/core/storage/migrate.ts";
import { INITIAL_MIGRATION } from "../src/core/storage/migrations/0001-initial.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";

// 0101 — вторая выпущенная миграция: тесты фиксируют префикс из двух записей, следующие миграции их не трогают (T380 R-04).
const DEFS_0101 = MIGRATION_DEFS.slice(0, 2);
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
});
afterEach(() => st.close());

const counting = (host: MigrationHost): { host: MigrationHost; applied: number[] } => {
  const applied: number[] = [];
  return { applied, host: { appliedCount: () => host.appliedCount(), apply: (statements) => (applied.push(statements.length), host.apply(statements)) } };
};
const tableExists = () => st.port.get("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'node_key'") !== undefined;
const version = () => st.port.get<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_version'")?.value;

describe("0101 поверх базы версии 1", () => {
  it("0101 — additive, версия 2 следует за версией 1", () => {
    expect(DEFS_0101.map((d) => [d.logical, d.version, d.group])).toEqual([["0001", 1, "additive"], ["0101", 2, "additive"]]);
  });

  it("база версии 1 открывается кодом с 0101, получает версию 2 хвост из 3 операторов (85 → 88), повтор не добавляет операторов", () => {
    expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: [INITIAL_MIGRATION], now: () => 0 })).toEqual({ ok: true, value: { status: "ready", schemaVersion: 1 } });
    expect(tableExists()).toBe(false);
    expect(st.host.appliedCount()).toBe(85);

    const first = counting(st.host);
    expect(runMigrations({ holdBreaking: false, port: st.port, host: first.host, defs: DEFS_0101, now: () => 0 })).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
    // Раннер передаёт хосту весь список; хост применяет только непримёненный хвост (индекс оператора = позиция).
    expect(first.applied).toEqual([88]);
    expect(tableExists()).toBe(true);
    expect(version()).toBe("2");
    expect(st.host.appliedCount()).toBe(88);

    const second = counting(st.host);
    expect(runMigrations({ holdBreaking: false, port: st.port, host: second.host, defs: DEFS_0101, now: () => 0 })).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
    expect(second.applied).toEqual([88]);
    expect(st.host.appliedCount()).toBe(88);
  });

  it("чистая база: сразу версия 2 (88 операторов), 0001 без изменений", () => {
    expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: DEFS_0101, now: () => 0 })).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
    expect(st.host.appliedCount()).toBe(88);
  });

  describe("обязательные столбцы node_key (M-1): NULL и пустая строка отклоняются", () => {
    const COLUMNS = ["fingerprint", "node_id", "public_key", "state", "created_at", "created_by"] as const;
    const GOOD = { fingerprint: "a".repeat(64), node_id: "n1", public_key: "b".repeat(64), state: "active", created_at: 1, created_by: "t" };
    const insert = (over: Partial<Record<(typeof COLUMNS)[number], string | number | null>>): boolean => {
      const row = { ...GOOD, ...over };
      try {
        st.port.run(`INSERT INTO node_key (${COLUMNS.join(", ")}) VALUES (?, ?, ?, ?, ?, ?)`, COLUMNS.map((c) => row[c]));
        return true;
      } catch {
        return false;
      }
    };
    beforeEach(() => {
      runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: DEFS_0101, now: () => 0 });
    });

    it("эталонная строка принимается", () => {
      expect(insert({})).toBe(true);
    });

    it.each(COLUMNS)("NULL в %s → отклонено", (column) => {
      expect(insert({ [column]: null })).toBe(false);
    });

    it.each(["fingerprint", "node_id", "public_key", "state"] as const)("пустая строка в %s → отклонено", (column) => {
      expect(insert({ [column]: "" })).toBe(false);
    });

    it("retired_at допускает NULL (действующий ключ)", () => {
      expect(insert({})).toBe(true);
      expect(st.port.get<{ retired_at: number | null }>("SELECT retired_at FROM node_key")).toEqual({ retired_at: null });
    });
  });
});
