// D835: тестовый порт держит нативные объекты хранилища до close(); незакрытое хранилище — до конца воркера (ADR-0002 §5а).
import { describe, expect, it } from "vitest";
import { createTestStorage, retainedNative } from "./support/sqlite-port.ts";

/** Базы и число выражений, добавленные в реестр после отметки `before`. */
const since = (before: ReturnType<typeof retainedNative>) => {
  const now = retainedNative();
  return { databases: now.databases.filter((db) => !before.databases.includes(db)), statements: now.statements - before.statements };
};
/** Хранилище и его база в реестре. */
function opened() {
  const before = retainedNative();
  const storage = createTestStorage();
  return { storage, db: since(before).databases[0] };
}

describe("удержание нативных объектов тестового порта", () => {
  it("close() снимает базу и выражения именно своего хранилища; незакрытые держатся и работают", () => {
    const before = retainedNative();
    const first = opened();
    const closed = opened();
    const last = opened();
    first.storage.port.run("CREATE TABLE t (a)");
    closed.storage.port.run("CREATE TABLE t (a)");
    closed.storage.port.run("INSERT INTO t VALUES (?)", [1]);
    closed.storage.port.all("SELECT a FROM t");
    expect(since(before)).toEqual({ databases: [first.db, closed.db, last.db], statements: 4 });
    closed.storage.close();
    expect(since(before).databases).toEqual([first.db, last.db]);
    expect(since(before).statements).toBe(1);
    closed.storage.close();
    expect(() => closed.storage.port.all("SELECT 1")).toThrow(/not open/);
    expect(since(before).databases).toEqual([first.db, last.db]);
    expect(since(before).statements).toBe(1);
    first.storage.port.run("INSERT INTO t VALUES (2)");
    expect(first.storage.port.all("SELECT a FROM t")).toEqual([{ a: 2 }]);
    expect(since(before).statements).toBe(3);
  });

  it("close() посреди транзакции: выражение отката тоже не остаётся в реестре", () => {
    const before = retainedNative();
    const storage = createTestStorage();
    expect(() => storage.port.transaction(() => void storage.close())).toThrow();
    expect(since(before)).toEqual({ databases: [], statements: 0 });
  });
});
