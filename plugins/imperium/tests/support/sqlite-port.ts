// Тестовая реализация SqlPort на better-sqlite3 в памяти. Только для тестов: код плагина открывает
// свою базу исключительно через bb.storage.database() (ADR-0002 §1, правило tests/architecture.test.ts).
// Никогда не открывает файл: только ":memory:" или образ базы из памяти.
//
// Время жизни нативных объектов (D1, T084/T099/T109, D835; ADR-0002 §5а). Сборка better-sqlite3 12.11.1 из исходников под
// Node 24.20.0 аварийно завершала процесс (`Assertion failed: (env) != nullptr` / SIGABRT), когда сборщик мусора уничтожал её
// нативный объект — выражение или базу. Готовые сборки 12.11.1 и 13.0.3 этого не делают (проба T1446: по 80 запусков, аварий 0;
// контроль на сборке из исходников — 11 из 80). Поэтому объекты удерживаются, пока хранилище открыто, а не до конца воркера:
// после `close()` ссылки на базу и её выражения снимаются — иначе память воркера растёт с каждым закрытым хранилищем.
// Незакрытое хранилище держится до конца воркера. Ворота остаются единственными:
//  - базу создаёт только `openRetained` (кладёт в `retainedDatabases`);
//  - выражения готовит только `prepareRetained` (кэш хранилища, записанный в `retainedStatements`);
//  - прямые `new Database`/`prepare`/`exec`/`pragma`/`transaction` вне ворот, `db["prepare"]` и деструктуризация
//    запрещены, их ловит tests/sqlite-port-guard.test.ts. Транзакции — выражениями BEGIN/SAVEPOINT через `prepareRetained`
//    (`db.transaction` готовит выражения мимо неё), с проверкой `inTransaction` перед откатом, как у better-sqlite3.
// Порядок закрытия (`close`): откатить открытую транзакцию → закрыть базу → снять её и выражения с удержания.
import Database from "better-sqlite3";
import {
  ImmediateRequiredError, StorageBusyError, SqlConstraintError, SqlReadOnlyError, TxAbortedError, type RunResult, type SqlParams, type SqlPort,
} from "../../src/core/storage/sql-port.ts";
import { verifiedMigrationCount, MigrationHostRejected, type MigrationHost } from "../../src/core/storage/migrate.ts";

export interface TestStorage {
  readonly port: SqlPort;
  /** Имитация `bb.storage.migrate`: индекс оператора = id, изменённый или переиспользованный индекс отвергается. */
  readonly host: MigrationHost;
  /** Закрывает базу; `rolledBack` — пришлось ли откатывать открытую транзакцию. Повторный вызов безопасен. */
  close(): { readonly rolledBack: boolean };
  /** Образ базы: из него `createTestStorage(image)` открывает независимую копию. */
  image(): Uint8Array;
}

type Statement = Database.Statement<unknown[]>;

/** Открытые базы воркера: удерживаются до `close()` своего хранилища (см. заголовок файла). */
const retainedDatabases: Database.Database[] = [];

/** Единственное место, где создаётся база: только в памяти, с удержанием. */
export function openRetained(image?: Uint8Array): Database.Database {
  const db = image === undefined ? new Database(":memory:") : new Database(Buffer.from(image));
  retainedDatabases.push(db);
  return db;
}

/** Единственное место, где снимается образ базы. */
function imageOf(db: Database.Database): Uint8Array {
  return db.serialize();
}

/** Выражения открытых хранилищ по их базам (кэш хранилища по тексту SQL). */
const retainedStatements = new Map<Database.Database, Map<string, Statement>>();

/** Какие базы и сколько выражений сейчас удерживается (tests/sqlite-port-retention.test.ts). */
export function retainedNative(): { databases: readonly unknown[]; statements: number } {
  let statements = 0;
  for (const cache of retainedStatements.values()) statements += cache.size;
  return { databases: [...retainedDatabases], statements };
}

/** Единственное место, где готовится выражение: кэширует по тексту и удерживает вместе с кэшем. */
function prepareRetained(db: Database.Database, cache: Map<string, Statement>, sql: string): Statement {
  let s = cache.get(sql);
  if (!s) {
    s = db.prepare(sql);
    cache.set(sql, s);
    retainedStatements.set(db, cache);
  }
  return s;
}

/** Только после `db.close()`: закрытую базу и её выражения удерживать незачем. */
function release(db: Database.Database): void {
  retainedStatements.delete(db);
  const at = retainedDatabases.lastIndexOf(db);
  if (at >= 0) retainedDatabases.splice(at, 1);
}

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

function wrap<T>(fn: () => T, failure?: StatementFailure): T {
  try {
    return fn();
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (failure && code === "SQLITE_BUSY_SNAPSHOT") failure.snapshot = error;
    if (typeof code === "string" && code.startsWith("SQLITE_CONSTRAINT")) {
      throw new SqlConstraintError((error as Error).message);
    }
    if (code === "SQLITE_READONLY") throw new SqlReadOnlyError((error as Error).message);
    throw error;
  }
}

export function createTestStorage(image?: Uint8Array): TestStorage {
  const db = openRetained(image);
  const cache = new Map<string, Statement>();
  const stmt = (sql: string): Statement => prepareRetained(db, cache, sql);
  let depth = 0;
  let immediate = false;
  const failure: StatementFailure = {};
  let closed = false;

  const inTx = (): boolean => !closed && db.inTransaction;

  // R-2 (T117): внутри единицы работы (depth > 0) транзакции уже нет — её сняла сама SQLite. Дальнейшие записи ушли бы
  // в autocommit и зафиксировались, поэтому порт отказывает. Закрытая база сюда не относится: её ошибку отдаёт драйвер.
  const assertAlive = (): void => {
    if (depth > 0 && !closed && !db.inTransaction) throw new TxAbortedError();
  };

  function rollbackTransaction(top: boolean, name: string): boolean {
    // SQLite мог откатить транзакцию сам (INSERT OR ROLLBACK, RAISE(ROLLBACK), SQLITE_FULL…) или базу закрыли:
    // откатывать нечего, а второй ROLLBACK подменил бы исходную ошибку.
    const active = inTx();
    if (active) {
      if (top) stmt("ROLLBACK").run();
      else {
        stmt(`ROLLBACK TO ${name}`).run();
        stmt(`RELEASE ${name}`).run();
      }
    }
    return active;
  }

  function commitTransaction(top: boolean, name: string): void {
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
  }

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
      const active = rollbackTransaction(top, name);
      rethrowAfterRollback(error, immediate, active, failure);
    } finally {
      failure.snapshot = undefined;
      if (top) immediate = false;
    }
    depth -= 1;
    commitTransaction(top, name);
    return value;
  };

  // Параметры материализуются ВНЕ `wrap` (P3A-07f, D173): исключение геттера вызывающего не становится отказом драйвера.
  const port: SqlPort = {
    run: (sql: string, params: SqlParams = []): RunResult => {
      const values = [...params];
      return wrap(() => {
        assertAlive();
        const r = stmt(sql).run(...values);
        return { changes: r.changes, lastInsertRowid: Number(r.lastInsertRowid) };
      }, failure);
    },
    get: <T>(sql: string, params: SqlParams = []) => {
      const values = [...params];
      return wrap(() => (assertAlive(), stmt(sql).get(...values) as T | undefined), failure);
    },
    all: <T>(sql: string, params: SqlParams = []) => {
      const values = [...params];
      return wrap(() => (assertAlive(), stmt(sql).all(...values) as T[]), failure);
    },
    transaction: (fn, options) => wrap(() => transaction(fn, options)),
  };

  const host = createMigrationHost(stmt, transaction);

  return {
    port,
    host,
    image: () => imageOf(db),
    close() {
      if (closed) return { rolledBack: false };
      closed = true;
      const rolledBack = db.inTransaction;
      if (rolledBack) stmt("ROLLBACK").run();
      depth = 0;
      db.close();
      release(db);
      return { rolledBack };
    },
  };
}

function createMigrationHost(stmt: (sql: string) => Statement, transaction: SqlPort["transaction"]): MigrationHost {
  return {
    appliedCount() {
      return verifiedMigrationCount(sql => stmt(sql).all(), "statement");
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
}
