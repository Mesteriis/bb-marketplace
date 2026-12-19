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
import { MigrationHostRejected, type MigrationHost } from "../../core/storage/migrate.ts";
import {
  SqlConstraintError, SqlReadOnlyError, TxAbortedError, type RunResult, type SqlParams, type SqlPort,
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

function mapDriverError<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.startsWith("SQLITE_CONSTRAINT")) throw new SqlConstraintError((error as Error).message);
    if (typeof code === "string" && code.startsWith("SQLITE_READONLY")) throw new SqlReadOnlyError((error as Error).message);
    throw error;
  }
}

export function createHostSql(storage: SqlStorageSdk): HostSql {
  let cachedDb: HostDb | undefined;
  let cache = new Map<string, Statement>();
  let depth = 0;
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

  // R-2: внутри единицы работы транзакции уже нет — её сняла сама SQLite; дальнейшая запись ушла бы в autocommit.
  const assertAlive = (): void => {
    if (depth > 0 && !released && !db().inTransaction) throw new TxAbortedError();
  };

  const transaction = <T>(fn: () => T): T => {
    assertAlive();
    const name = `sp${depth}`;
    const top = depth === 0;
    stmt(top ? "BEGIN" : `SAVEPOINT ${name}`).run();
    depth += 1;
    let value: T;
    try {
      value = fn();
    } catch (error) {
      depth -= 1;
      // SQLite мог откатить транзакцию сам или адаптер отключён: второй ROLLBACK подменил бы исходную ошибку.
      if (!released && db().inTransaction) {
        if (top) stmt("ROLLBACK").run();
        else {
          stmt(`ROLLBACK TO ${name}`).run();
          stmt(`RELEASE ${name}`).run();
        }
      }
      throw error;
    }
    depth -= 1;
    if (released) throw new Error("Адаптер хранилища отключён во время транзакции: изменения не сохранены.");
    if (!db().inTransaction) throw new TxAbortedError();
    try {
      stmt(top ? "COMMIT" : `RELEASE ${name}`).run();
    } catch (error) {
      if (!top) throw error;
      // Отказ самого COMMIT (отложенный внешний ключ, SQLITE_IOERR, SQLITE_BUSY…) — не отказ оператора программы: изменения
      // не сохранены, исход неизвестен (C-STO-1, ADR-0006 §1 `transaction_aborted`), а не сохраняемый `constraint_violation`.
      if (db().inTransaction) stmt("ROLLBACK").run();
      throw new TxAbortedError();
    }
    return value;
  };

  const port: SqlPort = {
    run: (sql: string, params: SqlParams = []): RunResult =>
      mapDriverError(() => {
        assertAlive();
        const s = stmt(sql);
        if (s.reader) {
          s.all(...params);
          return { changes: 0, lastInsertRowid: 0 };
        }
        const r = s.run(...params);
        return { changes: r.changes, lastInsertRowid: Number(r.lastInsertRowid) };
      }),
    get: <T>(sql: string, params: SqlParams = []) => mapDriverError(() => (assertAlive(), stmt(sql).get(...params) as T | undefined)),
    all: <T>(sql: string, params: SqlParams = []) => mapDriverError(() => (assertAlive(), stmt(sql).all(...params) as T[])),
    transaction: <T>(fn: () => T): T => mapDriverError(() => transaction(fn)),
  };

  const host: MigrationHost = {
    appliedCount() {
      const has = stmt("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='_bb_migrations'").get();
      return has ? (stmt("SELECT COUNT(*) AS n FROM _bb_migrations").get() as { n: number }).n : 0;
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

  return {
    port,
    host,
    release() {
      if (released) return { rolledBack: false };
      const open = db().inTransaction;
      if (open) stmt("ROLLBACK").run();
      released = true;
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
