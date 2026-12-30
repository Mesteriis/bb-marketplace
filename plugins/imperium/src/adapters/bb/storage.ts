// Адаптер хранилища поверх `bb.storage` (P3C-04, ADR-0002 §1, ADR-0004 B7/B8): `SqlPort`, `MigrationHost`, `KvPort`.
// ЕДИНСТВЕННОЕ место, где плагин держит хэндл БД: он берётся только из `bb.storage.database()` и наружу не выходит
// (у результата нет ни хэндла, ни `prepare`/`exec`/`pragma`). Файл базы плагин не открывает (память проекта, ADR-0007).
//
// Время жизни выражений: подготовленные выражения кэшируются по тексту и держатся, пока жив адаптер, — better-sqlite3 при
// уничтожении выражения сборщиком мусора под Node 24 способен аварийно завершить процесс (ADR-0002 §5а). Число текстов
// ограничено числом различных операторов программы.
// Транзакции — выражениями BEGIN/SAVEPOINT (не `db.transaction`): так вложенность и откат подчиняются тем же правилам, что у
// тестового порта, а снятую самим SQLite транзакцию адаптер видит по `inTransaction` (C-STO-1 1.1, R-2).
import type Database from "better-sqlite3";
import type { PluginKvStorage, PluginStorage } from "@get-bb/plugin-sdk";
import type { KvPort } from "../../core/storage/kv-port.ts";
import { verifiedMigrationCount, MigrationHostRejected, type MigrationHost } from "../../core/storage/migrate.ts";
import {
  ImmediateRequiredError, StorageBusyError, SqlConstraintError, SqlReadOnlyError, TxAbortedError, type RunResult, type SqlParams, type SqlPort,
} from "../../core/storage/sql-port.ts";

type HostDb = ReturnType<PluginStorage["database"]>;
type Statement = Database.Statement<unknown[]>;

/** Подмножество `bb.storage`, которое использует адаптер. */
export type SqlStorageSdk = Pick<PluginStorage, "database" | "migrate">;

export interface HostSql {
  readonly port: SqlPort;
  readonly host: MigrationHost;
  /**
   * Снимает открытую транзакцию и отключает адаптер (`rolledBack` — пришлось ли откатывать). Хэндл закрывает хост при
   * выгрузке плагина; повторный вызов безопасен.
   */
  release(): { readonly rolledBack: boolean };
}

const MODIFIED_MARK = "does not match the recorded statement";

// Вызывается после успешного ROLLBACK (в том числе до точки сохранения).
// Если SQLite уже сняла транзакцию, подтверждённого отката команды нет.
function rethrowAfterRollback(error: unknown, immediate: boolean, active: boolean, failure: StatementFailure): never {
  if (immediate && error !== undefined && error === failure.snapshot) {
    if (!active) throw new TxAbortedError();
    throw new StorageBusyError();
  }
  throw error;
}

// Метка принадлежит конкретному порту. Её ставят только операции SQL, не callback транзакции.
type StatementFailure = { snapshot?: unknown };

function mapDriverError<T>(fn: () => T, failure?: StatementFailure): T {
  try {
    return fn();
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (failure && code === "SQLITE_BUSY_SNAPSHOT") failure.snapshot = error;
    if (typeof code === "string" && code.startsWith("SQLITE_CONSTRAINT")) throw new SqlConstraintError((error as Error).message);
    if (typeof code === "string" && code.startsWith("SQLITE_READONLY")) throw new SqlReadOnlyError((error as Error).message);
    throw error;
  }
}

function connection(storage: SqlStorageSdk) {
  let cachedDb: HostDb | undefined;
  let cache = new Map<string, Statement>();
  let released = false;

  /** `database()` отдаёт один и тот же хэндл на всю загрузку; после закрытия хостом выражения прежнего хэндла негодны. */
  const db = (): HostDb => {
    if (released) throw new Error("Адаптер хранилища отключён: хэндл базы больше не используется.");
    const current = storage.database();
    if (current !== cachedDb) {
      cachedDb = current;
      cache = new Map();
    }
    return current;
  };
  const stmt = (sql: string): Statement => {
    const handle = db();
    let s = cache.get(sql);
    if (!s) {
      s = handle.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };

  return { db, stmt, released: () => released, disconnect: () => { released = true; } };
}

type Prepare = (sql: string) => Statement;

function rollbackTransaction(stmt: Prepare, top: boolean, name: string): void {
  if (top) stmt("ROLLBACK").run();
  else {
    stmt(`ROLLBACK TO ${name}`).run();
    stmt(`RELEASE ${name}`).run();
  }
}

function commitTransaction(db: () => HostDb, stmt: Prepare, top: boolean, name: string): void {
  try {
    stmt(top ? "COMMIT" : `RELEASE ${name}`).run();
  } catch (error) {
    if (!top) throw error;
    // Отказ самого COMMIT (отложенный внешний ключ, SQLITE_IOERR, SQLITE_BUSY…) — не отказ оператора программы: изменения
    // не сохранены, исход неизвестен (C-STO-1, ADR-0006 §1 `transaction_aborted`), а не сохраняемый `constraint_violation`.
    if (db().inTransaction) stmt("ROLLBACK").run();
    throw new TxAbortedError();
  }
}

// Параметры материализуются один раз ВНЕ `mapDriverError`: исключение, брошенное при чтении элемента массива (геттер
// вызывающего), остаётся тем же объектом и не помечается как отказ драйвера (P3A-07f, D173).
function sqlPort(stmt: Prepare, assertAlive: () => void, transaction: SqlPort["transaction"], failure: StatementFailure): SqlPort {
  return {
    run: (sql: string, params: SqlParams = []): RunResult => {
      const values = [...params];
      return mapDriverError(() => {
        assertAlive();
        const s = stmt(sql);
        if (s.reader) {
          s.all(...values);
          return { changes: 0, lastInsertRowid: 0 };
        }
        const r = s.run(...values);
        return { changes: r.changes, lastInsertRowid: Number(r.lastInsertRowid) };
      }, failure);
    },
    get: <T>(sql: string, params: SqlParams = []) => {
      const values = [...params];
      return mapDriverError(() => (assertAlive(), stmt(sql).get(...values) as T | undefined), failure);
    },
    all: <T>(sql: string, params: SqlParams = []) => {
      const values = [...params];
      return mapDriverError(() => (assertAlive(), stmt(sql).all(...values) as T[]), failure);
    },
    transaction: (fn, options) => mapDriverError(() => transaction(fn, options)),
  };
}

function migrationHost(storage: SqlStorageSdk, db: () => HostDb, stmt: Prepare): MigrationHost {
  return {
    appliedCount() {
      return verifiedMigrationCount(sql => stmt(sql).all(), "applied_at");
    },
    apply(statements) {
      try {
        storage.migrate(db(), [...statements]);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const code = typeof (error as { code?: unknown } | null)?.code === "string" ? (error as { code: string }).code : "";
        // Отказ оператора (изменён, синтаксис, ограничение) — `MigrationHostRejected`; сбой хоста (`SQLITE_CORRUPT`, `SQLITE_IOERR`,
        // `SQLITE_FULL` и др.) пробрасывается как есть: `startStorage` отдаёт его с `cause {name, code}` (T213-S1).
        if (message.includes(MODIFIED_MARK)) throw new MigrationHostRejected("modified", message);
        if (code === "SQLITE_ERROR" || code.startsWith("SQLITE_CONSTRAINT")) throw new MigrationHostRejected("failed", message);
        throw error;
      }
    },
  };
}

export function createHostSql(storage: SqlStorageSdk): HostSql {
  const { db, stmt, released, disconnect } = connection(storage);
  let depth = 0;
  let immediate = false;
  const failure: StatementFailure = {};

  // R-2: внутри единицы работы транзакции уже нет — её сняла сама SQLite; дальнейшая запись ушла бы в autocommit.
  const assertAlive = (): void => {
    if (depth > 0 && !released() && !db().inTransaction) throw new TxAbortedError();
  };

  function begin(top: boolean, name: string, requested: boolean) {
    if (!top) {
      if (requested && !immediate) throw new ImmediateRequiredError();
      stmt(`SAVEPOINT ${name}`).run();
      return;
    }
    const sql = requested ? "BEGIN IMMEDIATE" : "BEGIN";
    try {
      stmt(sql).run();
      immediate = sql === "BEGIN IMMEDIATE";
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (requested && (code === "SQLITE_BUSY" || code === "SQLITE_BUSY_TIMEOUT")) throw new StorageBusyError();
      throw error;
    }
  }

  const transaction: SqlPort["transaction"] = <T>(fn: (immediate?: boolean) => T, options?: { immediate?: boolean }): T => {
    assertAlive();
    const name = `sp${depth}`;
    const top = depth === 0;
    begin(top, name, options?.immediate === true);
    failure.snapshot = undefined;
    depth += 1;
    let value: T;
    try {
      value = fn(immediate);
    } catch (error) {
      depth -= 1;
      const active = !released() && db().inTransaction;
      if (active) rollbackTransaction(stmt, top, name);
      rethrowAfterRollback(error, immediate, active, failure);
    } finally {
      failure.snapshot = undefined;
      if (top) immediate = false;
    }
    depth -= 1;
    if (released()) throw new Error("Адаптер хранилища отключён во время транзакции: изменения не сохранены.");
    if (!db().inTransaction) throw new TxAbortedError();
    commitTransaction(db, stmt, top, name);
    return value;
  };

  return {
    port: sqlPort(stmt, assertAlive, transaction, failure),
    host: migrationHost(storage, db, stmt),
    release() {
      if (released()) return { rolledBack: false };
      const open = db().inTransaction;
      if (open) stmt("ROLLBACK").run();
      disconnect();
      depth = 0;
      return { rolledBack: open };
    },
  };
}

/** `bb.storage.kv` как `KvPort`: домен тут не хранится, только зеркало `persist_gen` (ADR-0002 §5). */
export function createHostKv(kv: Pick<PluginKvStorage, "get" | "set">): KvPort {
  return {
    get: <T = unknown>(key: string) => kv.get<T>(key),
    set: (key, value) => kv.set(key, value),
  };
}
