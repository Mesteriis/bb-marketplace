// Тестовая реализация SqlPort на better-sqlite3 в памяти. Только для тестов: код плагина открывает
// свою базу исключительно через bb.storage.database() (ADR-0002 §1, правило tests/architecture.test.ts).
// Никогда не открывает файл: только ":memory:".
//
// Время жизни нативных объектов (D1, T084/T099/T109; ADR-0002 §5а). better-sqlite3 12.11.1, собранный из исходников под
// Node 24.20.0, аварийно завершает процесс (`Assertion failed: (env) != nullptr` / SIGABRT, стек `Statement::~Statement` или
// `Database::~Database` → `node::RemoveEnvironmentCleanupHook`), когда сборщик мусора уничтожает ЛЮБОЙ его нативный объект:
// и выражение, и базу. Воспроизводится вне vitest (T109, `gc-probe-stmt.cjs`); готовая сборка (prebuild) не затронута.
// Обход осознанный: тестовый порт удерживает ВСЕ нативные объекты до конца воркера.
//  - базу создаёт только `openRetained` (кладёт в `retainedDatabases`);
//  - выражения готовит только `prepareRetained` (кэш хранилища и `retainedStatements`);
//  - прямые `new Database`/`prepare`/`exec`/`pragma`/`transaction` вне ворот, `db["prepare"]` и деструктуризация
//    запрещены, их ловит tests/sqlite-port-guard.test.ts. Транзакции — выражениями BEGIN/SAVEPOINT через `prepareRetained`
//    (`db.transaction` готовит выражения мимо неё), с проверкой `inTransaction` перед откатом, как у better-sqlite3.
// Порядок закрытия (`close`): откатить открытую транзакцию → закрыть базу; объекты остаются в реестре до конца воркера.
import Database from "better-sqlite3";
import {
  SqlConstraintError, SqlReadOnlyError, TxAbortedError, type RunResult, type SqlParams, type SqlPort,
} from "../../src/core/storage/sql-port.ts";
import { MigrationHostRejected, type MigrationHost } from "../../src/core/storage/migrate.ts";

export interface TestStorage {
  readonly port: SqlPort;
  /** Имитация `bb.storage.migrate`: индекс оператора = id, изменённый или переиспользованный индекс отвергается. */
  readonly host: MigrationHost;
  /** Закрывает базу; `rolledBack` — пришлось ли откатывать открытую транзакцию. Повторный вызов безопасен. */
  close(): { readonly rolledBack: boolean };
}

type Statement = Database.Statement<unknown[]>;

/** Базы всех хранилищ воркера: удерживаются до его завершения (см. заголовок файла). */
const retainedDatabases: Database.Database[] = [];

/** Единственное место, где создаётся база: только в памяти, с удержанием до конца воркера. */
export function openRetained(): Database.Database {
  const db = new Database(":memory:");
  retainedDatabases.push(db);
  return db;
}

/** Выражения всех хранилищ воркера: удерживаются до его завершения (см. заголовок файла). */
const retainedStatements: Statement[] = [];

/** Единственное место, где готовится выражение: кэширует по тексту и удерживает до завершения воркера. */
function prepareRetained(db: Database.Database, cache: Map<string, Statement>, sql: string): Statement {
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    cache.set(sql, s);
    retainedStatements.push(s);
  }
  return s;
}

function wrap<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.startsWith("SQLITE_CONSTRAINT")) {
      throw new SqlConstraintError((error as Error).message);
    }
    if (code === "SQLITE_READONLY") throw new SqlReadOnlyError((error as Error).message);
    throw error;
  }
}

export function createTestStorage(): TestStorage {
  const db = openRetained();
  const cache = new Map<string, Statement>();
  const stmt = (sql: string): Statement => prepareRetained(db, cache, sql);
  let depth = 0;
  let closed = false;

  const inTx = (): boolean => !closed && db.inTransaction;

  // R-2 (T117): внутри единицы работы (depth > 0) транзакции уже нет — её сняла сама SQLite. Дальнейшие записи ушли бы
  // в autocommit и зафиксировались, поэтому порт отказывает. Закрытая база сюда не относится: её ошибку отдаёт драйвер.
  const assertAlive = (): void => {
    if (depth > 0 && !closed && !db.inTransaction) throw new TxAbortedError();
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
      // SQLite мог откатить транзакцию сам (INSERT OR ROLLBACK, RAISE(ROLLBACK), SQLITE_FULL…) или базу закрыли:
      // откатывать нечего, а второй ROLLBACK подменил бы исходную ошибку.
      if (inTx()) {
        if (top) stmt("ROLLBACK").run();
        else {
          stmt(`ROLLBACK TO ${name}`).run();
          stmt(`RELEASE ${name}`).run();
        }
      }
      throw error;
    }
    depth -= 1;
    // Обработчик проглотил ошибку автоотката и вернулся: фиксировать нечего, успех был бы ложным.
    if (!closed && !db.inTransaction) throw new TxAbortedError();
    try {
      stmt(top ? "COMMIT" : `RELEASE ${name}`).run();
    } catch (error) {
      if (!top) throw error;
      // P3C-04f: отказ самого COMMIT — TxAbortedError, как у адаптера хоста (C-STO-1, ADR-0006 §1).
      if (inTx()) stmt("ROLLBACK").run();
      throw new TxAbortedError();
    }
    return value;
  };

  const port: SqlPort = {
    run: (sql: string, params: SqlParams = []): RunResult =>
      wrap(() => {
        assertAlive();
        const r = stmt(sql).run(...params);
        return { changes: r.changes, lastInsertRowid: Number(r.lastInsertRowid) };
      }),
    get: <T>(sql: string, params: SqlParams = []) => wrap(() => (assertAlive(), stmt(sql).get(...params) as T | undefined)),
    all: <T>(sql: string, params: SqlParams = []) => wrap(() => (assertAlive(), stmt(sql).all(...params) as T[])),
    transaction: <T>(fn: () => T): T => wrap(() => transaction(fn)),
  };

  const host: MigrationHost = {
    appliedCount() {
      const has = stmt("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='_bb_migrations'").get();
      return has ? (stmt("SELECT COUNT(*) AS n FROM _bb_migrations").get() as { n: number }).n : 0;
    },
    apply(statements) {
      stmt("CREATE TABLE IF NOT EXISTS _bb_migrations (id INTEGER PRIMARY KEY, statement TEXT NOT NULL)").run();
      const applied = stmt("SELECT id, statement FROM _bb_migrations ORDER BY id").all() as { id: number; statement: string }[];
      for (const row of applied) {
        if (row.id >= statements.length || statements[row.id] !== row.statement) {
          throw new MigrationHostRejected("modified", `оператор ${row.id} изменён или переиспользован`);
        }
      }
      transaction(() => {
        for (let i = applied.length; i < statements.length; i += 1) {
          try {
            stmt(statements[i] as string).run();
          } catch (error) {
            throw new MigrationHostRejected("failed", `оператор ${i}: ${(error as Error).message}`);
          }
          stmt("INSERT INTO _bb_migrations (id, statement) VALUES (?, ?)").run(i, statements[i]);
        }
      });
    },
  };

  return {
    port,
    host,
    close() {
      if (closed) return { rolledBack: false };
      closed = true;
      const rolledBack = db.inTransaction;
      if (rolledBack) stmt("ROLLBACK").run();
      depth = 0;
      db.close();
      return { rolledBack };
    },
  };
}
