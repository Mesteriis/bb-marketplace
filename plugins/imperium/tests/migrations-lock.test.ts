// P3A-04 (5а): замок migrations.lock в репозитории против фактического состава MIGRATIONS.
// Лежит в tests/, потому что чтение файла (node:fs) запрещено в src/core (tests/architecture.test.ts).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { flattenMigrations, parseMigrationLock, verifyMigrationLock } from "../src/core/storage/migrate.ts";
import { MIGRATIONS, MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";

const lock = parseMigrationLock(readFileSync(new URL("../migrations.lock", import.meta.url), "utf8"));

describe("migrations.lock", () => {
  it("замок — литерал: записи 0001 (85 операторов, версия 1) и 0101 (3 оператора, версия 2)", () => {
    expect(lock.map((e) => [e.logical, e.version, e.statements])).toEqual([["0001", 1, 85], ["0101", 2, 3], ["0010", 3, 2]]);
  });

  it("отпечаток 0001 прежний (тексты операторов выпущенной миграции не менялись): 5a4eee91101c155d", () => {
    expect(lock[0]?.fingerprint).toBe("5a4eee91101c155d");
    expect(readFileSync(new URL("../migrations.lock", import.meta.url), "utf8").split("\n")[1]).toBe(
      "0001 version=1 statements=85 fingerprint=5a4eee91101c155d",
    );
  });

  it("отпечаток 0101 (P31-01, версия 2): d3f863ae9c2dc7b3", () => {
    expect(readFileSync(new URL("../migrations.lock", import.meta.url), "utf8").split("\n")[2]).toBe(
      "0101 version=2 statements=3 fingerprint=d3f863ae9c2dc7b3",
    );
  });

  it("состав MIGRATIONS = замок (0001 + 0101), новых невыпущенных нет", () => {
    expect(MIGRATION_DEFS.map((d) => [d.logical, d.version, d.statements.length, d.group])).toEqual([["0001", 1, 85, "additive"], ["0101", 2, 3, "additive"], ["0010", 3, 2, "additive"]]);
    expect(verifyMigrationLock(MIGRATION_DEFS, lock)).toEqual({ ok: true, value: 3 });
    expect(MIGRATIONS).toEqual(flattenMigrations(MIGRATION_DEFS));
    expect(MIGRATIONS).toHaveLength(90);
  });

  it("правка любого выпущенного оператора замок замечает", () => {
    const first = MIGRATION_DEFS[0];
    if (!first) throw new Error("нет миграции 0001");
    const edited = { ...first, statements: first.statements.map((s, i) => (i === 10 ? `${s} ` : s)) };
    const r = verifyMigrationLock([edited, ...MIGRATION_DEFS.slice(1)], lock);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.reason).toBe("modified");
  });
});
