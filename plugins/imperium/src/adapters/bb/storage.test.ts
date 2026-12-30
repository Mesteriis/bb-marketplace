// P3C-04: адаптер SqlPort/MigrationHost/KvPort на двойнике хоста (двойник tests/support/fake-storage-host.ts: настоящая миграция хоста SDK, better-sqlite3 в памяти).
// Ожидания — литералы из карточки P3C-04 и ADR-0002/0004. Живая проверка на настоящем хосте — P3C-07 (ADR4:M-1, B-1, B-2).
import { afterAll, describe, expect, it } from "vitest";
import { SqlConstraintError, SqlReadOnlyError } from "../../core/storage/sql-port.ts";
import { MigrationHostRejected, runMigrations } from "../../core/storage/migrate.ts";
import { createUnitOfWork } from "../../core/storage/unit-of-work.ts";
import { INITIAL_MIGRATION } from "../../core/storage/migrations/0001-initial.ts";
import { sqlPortContract } from "../../../tests/support/sql-port-contract.ts";
import { createStorageHost, disposeStorageHosts, retainForWorker } from "../../../tests/support/fake-storage-host.ts";
import { createHostKv, createHostSql } from "./storage.ts";

afterAll(() => disposeStorageHosts());

const make = () => {
  const h = createStorageHost();
  const sql = createHostSql(h.storage);
  retainForWorker(sql);
  return { h, sql };
};

sqlPortContract("src/adapters/bb/storage.ts на фейковом хосте SDK", () => {
  const { sql } = make();
  return { port: sql.port, host: sql.host, close: () => sql.release() };
});

describe("адаптер хранилища: границы", () => {
  it("(1) хэндл БД наружу не выходит: у результата только port, host, release; у порта только run/get/all/transaction", () => {
    const { sql } = make();
    expect(Object.keys(sql).sort()).toEqual(["host", "port", "release"]);
    expect(Object.keys(sql.port).sort()).toEqual(["all", "get", "run", "transaction"]);
    expect(Object.keys(sql.host).sort()).toEqual(["appliedCount", "apply"]);
    for (const part of [sql, sql.port, sql.host]) {
      for (const name of ["prepare", "exec", "pragma", "inTransaction", "close", "database"]) expect(name in part).toBe(false);
    }
  });

  it("(5) appliedCount() равен числу строк _bb_migrations: одна строка на оператор", () => {
    const { h, sql } = make();
    sql.host.apply(["CREATE TABLE a (x TEXT)", "CREATE TABLE b (x TEXT)", "CREATE TABLE c (x TEXT)"]);
    expect(sql.port.get("SELECT COUNT(*) AS n FROM _bb_migrations")).toEqual({ n: 3 });
    expect(sql.host.appliedCount()).toBe(3);
  });

  it("(8) изменённый оператор — MigrationHostRejected(modified) с текстом хоста; упавший — failed; порядок сохраняется", () => {
    const { h, sql } = make();
    sql.host.apply(["CREATE TABLE m1 (x TEXT)", "CREATE TABLE m2 (x TEXT)"]);
    const err = (() => {
      try {
        sql.host.apply(["CREATE TABLE m1 (x TEXT, y TEXT)", "CREATE TABLE m2 (x TEXT)"]);
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(err).toBeInstanceOf(MigrationHostRejected);
    expect((err as MigrationHostRejected).kind).toBe("modified");
    expect((err as MigrationHostRejected).message).toContain("does not match the recorded statement");
    const failed = (() => {
      try {
        sql.host.apply(["CREATE TABLE m1 (x TEXT)", "CREATE TABLE m2 (x TEXT)", "INSERT INTO нет_такой (x) VALUES (1)"]);
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect((failed as MigrationHostRejected).kind).toBe("failed");
    expect(sql.port.all("SELECT id FROM _bb_migrations ORDER BY id")).toEqual([{ id: 0 }, { id: 1 }]);
  });

  it("(6) PRAGMA query_only включается на время read и выключается после; утёкший читатель после read отклоняется", () => {
    const { sql } = make();
    sql.port.run("CREATE TABLE t (id TEXT PRIMARY KEY)");
    const uow = createUnitOfWork(sql.port, () => null);
    let leaked: { get: (q: string) => unknown } | undefined;
    const inside = uow.read((r) => {
      leaked = r;
      return sql.port.get<{ query_only: number }>("PRAGMA query_only");
    });
    expect(inside).toEqual({ query_only: 1 });
    expect(sql.port.get("PRAGMA query_only")).toEqual({ query_only: 0 });
    expect(() => leaked?.get("SELECT 1 AS x")).toThrow();
    sql.port.run("INSERT INTO t (id) VALUES ('a')");
  });

  it("(6) SQLITE_READONLY хоста — SqlReadOnlyError", () => {
    const { sql } = make();
    sql.port.run("CREATE TABLE t (id TEXT)");
    sql.port.run("PRAGMA query_only = 1");
    expect(() => sql.port.run("INSERT INTO t (id) VALUES ('a')")).toThrow(SqlReadOnlyError);
  });

  it("(6) безопасный режим: запись отклоняется единицей работы, чтение работает", () => {
    const { sql } = make();
    sql.port.run("CREATE TABLE t (id TEXT)");
    sql.port.run("INSERT INTO t (id) VALUES ('a')");
    const uow = createUnitOfWork(sql.port, () => "schema_too_new");
    const r = uow.run((tx) => tx.run("INSERT INTO t (id) VALUES ('b')"));
    expect(r).toMatchObject({ ok: false, error: { code: "safe_mode", reason: "schema_too_new" } });
    expect(uow.read((rd) => rd.all("SELECT id FROM t"))).toEqual([{ id: "a" }]);
  });

  it("(7) триггер RAISE(ABORT) — SqlConstraintError; журнал event неизменяем по настоящей схеме 0001 (UPDATE/DELETE/REPLACE/конфликтная вставка)", () => {
    const { sql } = make();
    expect(runMigrations({ holdBreaking: false, port: sql.port, host: sql.host, defs: [INITIAL_MIGRATION], now: () => 0 })).toEqual({
      ok: true,
      value: { status: "ready", schemaVersion: 1 },
    });
    const ins = (verb: string, id: string, extra = "") =>
      `${verb} INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, result, created_at, updated_at, created_by) VALUES ('${id}','n1',1,1,1,'observed','x','ok',1,1,'t')${extra}`;
    sql.port.run(ins("INSERT", "e1"));
    expect(() => sql.port.run("UPDATE event SET result='y' WHERE id='e1'")).toThrow(SqlConstraintError);
    expect(() => sql.port.run("DELETE FROM event WHERE id='e1'")).toThrow(SqlConstraintError);
    expect(() => sql.port.run(ins("INSERT OR REPLACE", "e1"))).toThrow(SqlConstraintError);
    expect(() => sql.port.run(ins("INSERT", "e1"))).toThrow(SqlConstraintError);
    expect(() => sql.port.run(ins("INSERT", "e1", " ON CONFLICT DO NOTHING"))).toThrow(SqlConstraintError);
    expect(sql.port.all("SELECT id, result FROM event")).toEqual([{ id: "e1", result: "ok" }]);
  });

  it("(7) RAISE(ABORT) пользовательского триггера — SqlConstraintError", () => {
    const { sql } = make();
    sql.port.run("CREATE TABLE t (id TEXT)");
    sql.port.run("CREATE TRIGGER t_no BEFORE INSERT ON t BEGIN SELECT RAISE(ABORT, 'нельзя'); END");
    expect(() => sql.port.run("INSERT INTO t (id) VALUES ('a')")).toThrow(SqlConstraintError);
  });

  it("F-1: release() при открытой транзакции действительно откатывает её на хосте, запись не фиксируется", () => {
    const { h, sql } = make();
    sql.port.run("CREATE TABLE t (id TEXT)");
    let report: { rolledBack: boolean } | undefined;
    expect(() =>
      sql.port.transaction(() => {
        sql.port.run("INSERT INTO t (id) VALUES ('a')");
        expect(h.storage.database().inTransaction).toBe(true);
        report = sql.release();
        expect(h.storage.database().inTransaction).toBe(false);
      }),
    ).toThrow();
    expect(report).toEqual({ rolledBack: true });
    expect(createHostSql(h.storage).port.all("SELECT id FROM t")).toEqual([]);
  });

  it("F-1: после release() адаптер отключён — любое обращение отказывает, повторный release безопасен", () => {
    const { sql } = make();
    sql.port.run("CREATE TABLE t (id TEXT)");
    expect(sql.release()).toEqual({ rolledBack: false });
    expect(() => sql.port.run("INSERT INTO t (id) VALUES ('a')")).toThrow(/отключён/);
    expect(() => sql.port.get("SELECT 1 AS x")).toThrow(/отключён/);
    expect(() => sql.port.all("SELECT 1 AS x")).toThrow(/отключён/);
    expect(() => sql.port.transaction(() => 1)).toThrow(/отключён/);
    expect(() => sql.host.appliedCount()).toThrow(/отключён/);
    expect(() => sql.host.apply(["CREATE TABLE z (x TEXT)"])).toThrow(/отключён/);
    expect(sql.release()).toEqual({ rolledBack: false });
  });

  it("(8) порядок операторов миграции сохраняется: зависимые операторы применяются по индексам 0…n", () => {
    const { sql } = make();
    sql.host.apply(["CREATE TABLE o (n INTEGER)", "INSERT INTO o (n) VALUES (1)", "UPDATE o SET n = n + 10", "CREATE TABLE o2 AS SELECT n FROM o"]);
    expect(sql.port.all("SELECT n FROM o2")).toEqual([{ n: 11 }]);
    expect(sql.port.all("SELECT id FROM _bb_migrations ORDER BY id")).toEqual([{ id: 0 }, { id: 1 }, { id: 2 }, { id: 3 }]);
  });

  it("(7) дедупликация журнала — SELECT→INSERT (data-schema §7): повтор не пишет вторую строку и не падает", () => {
    const { sql } = make();
    expect(runMigrations({ holdBreaking: false, port: sql.port, host: sql.host, defs: [INITIAL_MIGRATION], now: () => 0 }).ok).toBe(true);
    const writeOnce = (): void => {
      const exists = sql.port.get("SELECT 1 AS present FROM event WHERE id = 'd1'");
      if (exists === undefined) {
        sql.port.run(
          "INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, result, created_at, updated_at, created_by) VALUES ('d1','n1',1,1,1,'observed','x','ok',1,1,'t')",
        );
      }
    };
    writeOnce();
    writeOnce();
    expect(sql.port.get("SELECT COUNT(*) AS n FROM event")).toEqual({ n: 1 });
  });

  it("M-04: расширенные коды SQLITE_READONLY_* хоста — тоже SqlReadOnlyError", () => {
    for (const code of ["SQLITE_READONLY", "SQLITE_READONLY_DBMOVED", "SQLITE_READONLY_RECOVERY"]) {
      const failing = {
        inTransaction: false,
        prepare: () => ({
          reader: false,
          run: () => {
            throw Object.assign(new Error("attempt to write a readonly database"), { code });
          },
        }),
      };
      const sql = createHostSql({ database: () => failing as never, migrate: () => undefined });
      expect(() => sql.port.run("INSERT INTO t VALUES (1)"), code).toThrow(SqlReadOnlyError);
    }
  });

  it("(8) незавершённая миграция: известный префикс достраивается, неизвестные операторы — schema_too_new", () => {
    const v = (n: number) =>
      "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES " +
      `('schema_version', '${n}', 0, 0, 'system') ON CONFLICT(key) DO UPDATE SET value = excluded.value`;
    const create = "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER, updated_at INTEGER, created_by TEXT)";
    const defsOf = (stmts: string[]) => [{ logical: "0001", version: 1, group: "additive" as const, statements: stmts }];
    // Префикс: применён только оператор 0 из трёх, версия не записана.
    const a = make();
    const known = [create, "CREATE TABLE k (x TEXT)", v(1)];
    a.sql.host.apply([known[0] as string]);
    const outcomeA = runMigrations({ holdBreaking: false, port: a.sql.port, host: a.sql.host, defs: defsOf(known), now: () => 0 });
    expect(outcomeA).toEqual({ ok: true, value: { status: "ready", schemaVersion: 1 } });
    expect(a.sql.host.appliedCount()).toBe(3);
    // Неизвестные операторы: хост применил больше, чем знает эта программа.
    const b = make();
    b.sql.host.apply([...known, "CREATE TABLE future (x TEXT)"]);
    const outcomeB = runMigrations({ holdBreaking: false, port: b.sql.port, host: b.sql.host, defs: defsOf(known), now: () => 0 });
    expect(outcomeB).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 1, reason: "schema_too_new" } });
  });
});

describe("адаптер kv", () => {
  it("get/set проходят к kv хоста; неизвестный ключ — undefined", async () => {
    const h = createStorageHost();
    const kv = createHostKv(h.storage.kv);
    expect(await kv.get("imperium.persist_gen")).toBeUndefined();
    await kv.set("imperium.persist_gen", { instance_uuid: "u", gen: 3 });
    expect(await kv.get("imperium.persist_gen")).toEqual({ instance_uuid: "u", gen: 3 });
  });
  it("значение больше 256 КБ отвергается хостом, ошибка проходит наружу", async () => {
    const h = createStorageHost();
    const kv = createHostKv(h.storage.kv);
    await expect(kv.set("big", "x".repeat(300_000))).rejects.toThrow();
  });
});
