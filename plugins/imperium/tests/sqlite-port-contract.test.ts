// P-03: контрактный набор на тестовой реализации порта (better-sqlite3 в памяти).
import { describe, expect, it } from "vitest";
import { MigrationHostRejected } from "../src/core/storage/migrate.ts";
import { sqlPortContract } from "./support/sql-port-contract.ts";
import { createTestStorage } from "./support/sqlite-port.ts";

sqlPortContract("tests/support/sqlite-port.ts", () => createTestStorage());

// R-1 (T117): строгое поведение именно тестового хоста, не общий контракт. Настоящий хост принимает такой оператор
// (`database.exec`); отказ `multi_statement` — правило ядра (`verifyMigrationLock`), адаптер P3C-04 его не реализует.
describe("тестовый хост tests/support/sqlite-port.ts (строгий)", () => {
  it("оператор из нескольких инструкций отвергается как failed, без частичного применения", () => {
    const s = createTestStorage();
    try {
      s.host.apply(["CREATE TABLE a (x TEXT); CREATE TABLE b (x TEXT)"]);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(MigrationHostRejected);
      expect((e as MigrationHostRejected).kind).toBe("failed");
    }
    expect(s.host.appliedCount()).toBe(0);
    expect(s.port.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('a','b')")).toEqual({ n: 0 });
    s.close();
  });
});
