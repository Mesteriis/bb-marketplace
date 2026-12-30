import { expect, it, vi } from "vitest";
import { MigrationJournalGap, verifiedMigrationCount } from "../../src/core/storage/migrate.ts";

// T789: SQLite связала бы WITHOUT ROWID с notnull=1. Изолируем только wr.
function reader(wr: 0 | 1) {
  const common = { catalog: "main", object: "table", kind: "table", wr, strict: 0, fk: 0, hidden: 0, dflt_value: null };
  return vi.fn((_sql: string): unknown[] => []).mockReturnValueOnce([
    { ...common, cid: 0, name: "id", type: "INTEGER", notnull: 0, pk: 1 },
    { ...common, cid: 1, name: "applied_at", type: "INTEGER", notnull: 1, pk: 0 },
  ]);
}

it("T789: прежняя форма SDK допускает пустой журнал", () => {
  const read = reader(0);
  expect(verifiedMigrationCount(read, "applied_at")).toBe(0);
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenNthCalledWith(2, "SELECT id FROM main._bb_migrations ORDER BY id");
});

it("T789: wr=1 исключает чтение id даже при id.notnull=0", () => {
  const read = reader(1);
  expect(() => verifiedMigrationCount(read, "applied_at")).toThrow(MigrationJournalGap);
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith(expect.stringContaining("pragma_table_list"));
});
