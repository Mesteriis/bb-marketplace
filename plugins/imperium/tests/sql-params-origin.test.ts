// P3A-07f (D173): происхождение ошибок при чтении SQL-параметров. Исключение, брошенное при вычислении параметров
// (геттер индекса 0 у обычного массива), не должно становиться отказом драйвера, даже если его код совпадает с кодом
// SQLITE_BUSY_SNAPSHOT. Ожидаемые значения записаны литералами из карточки P3A-07f, а не вычислены кодом порта.
import { expect, it, vi } from "vitest";
import { createStorageHost } from "./support/fake-storage-host.ts";
import { createTestStorage } from "./support/sqlite-port.ts";
import { withFileDatabases } from "./support/sqlite-file-port.ts";
import { createHostSql } from "../src/adapters/bb/storage.ts";
import { runGraphCommand } from "../src/core/application/rust-task-graph.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { runMigrations, type MigrationHost } from "../src/core/storage/migrate.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import type { SqlParams, SqlPort, SqlValue } from "../src/core/storage/sql-port.ts";

interface Storage {
  readonly port: SqlPort;
  readonly host: MigrationHost;
}

interface Env {
  readonly name: string;
  open(fn: (storage: Storage) => void): void;
}

// Три среды: тестовый порт в памяти, адаптер хоста с тестовым хостом и файловый WAL.
const envs: Env[] = [
  {
    name: "память",
    open(fn) {
      const storage = createTestStorage();
      try { fn(storage); } finally { storage.close(); }
    },
  },
  {
    name: "хост",
    open(fn) {
      const host = createStorageHost({ directory: false });
      const sql = createHostSql(host.storage);
      try { fn(sql); } finally { sql.release(); host.dispose(); }
    },
  },
  {
    name: "WAL",
    open(fn) {
      withFileDatabases(first => fn(first));
    },
  },
];

const OK = { ok: true, status: "ok", value: { recorded: 0, already_exists: 0 } } as const;
const busy = { ok: false, status: "rejected", error: { code: "storage_busy", params: {}, retryable: true } };
const aborted = { ok: false, status: "unknown", error: { code: "transaction_aborted", params: {}, retryable: true } };

const UPDATE_TITLE = "UPDATE task SET title=? WHERE id='A'";
const SELECT_PARAM = "SELECT ?";

function initialize(storage: Storage) {
  runMigrations({ ...storage, defs: MIGRATION_DEFS, holdBreaking: false, now: () => 1 });
  for (const id of ["A", "B", "C", "D", "X", "Y", "Z", "foreign"]) {
    storage.port.run(`INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by)
      VALUES (?, ?, 'p', 'task', 'inbox', 'runnable', 1, 1, 'user')`, [id, id === "foreign" ? "other" : "c"]);
  }
}

// Массив параметров, у которого чтение индекса 0 считается и либо отдаёт значение, либо бросает заранее созданную ошибку.
function argument(read: () => SqlValue): { params: SqlParams; reads: () => number } {
  let reads = 0;
  const params: SqlValue[] = [];
  Object.defineProperty(params, 0, {
    enumerable: true,
    configurable: true,
    get: () => {
      reads += 1;
      return read();
    },
  });
  return { params, reads: () => reads };
}

function poisoned(error: Error) {
  return argument(() => { throw error; });
}

function counted(value: SqlValue) {
  return argument(() => value);
}

// Перехват методов выражений на общем прототипе better-sqlite3: `before` может бросить до настоящего вызова.
type StatementMethod = "run" | "get" | "all";
type StatementPrototype = Record<StatementMethod, (this: { source: string }, ...args: unknown[]) => unknown>;

function statementPrototype(): StatementPrototype {
  const host = createStorageHost({ directory: false });
  try {
    return Object.getPrototypeOf(host.storage.database().prepare("SELECT 1")) as StatementPrototype;
  } finally {
    host.dispose();
  }
}

function intercept(before: (method: StatementMethod, sql: string) => void): () => void {
  const proto = statementPrototype();
  const spies = (["run", "get", "all"] as const).map(method => {
    const original = proto[method];
    return vi.spyOn(proto, method).mockImplementation(function (this: { source: string }, ...args: unknown[]) {
      before(method, this.source);
      return original.apply(this, args);
    });
  });
  return () => {
    for (const spy of spies) spy.mockRestore();
  };
}

function rev(port: SqlPort) {
  return port.get<{ rev: number }>("SELECT rev FROM task WHERE id='A'");
}

// После отката: A.rev=1, версия графа 0 (строки meta нет), ни одной записи в журнал, события, очередь, назначения и граф.
function unchanged(port: SqlPort) {
  expect(rev(port)).toEqual({ rev: 1 });
  expect(port.all("SELECT * FROM meta WHERE key LIKE 'task_graph_rev:%'")).toEqual([]);
  for (const table of ["command_log", "event", "outbox", "assignment", "task_dependency"]) {
    expect(port.all(`SELECT * FROM ${table}`)).toEqual([]);
  }
}

// Литералы карточки: run с параметризованным UPDATE, get и all с SELECT ?; 3 среды × 3 метода = 9 случаев.
for (const env of envs) {
  for (const method of ["run", "get", "all"] as const) {
    it(`P3A-07f A (${env.name}, ${method}): исключение геттера параметра с кодом BUSY_SNAPSHOT сохраняет объект, после отката 0`, () => {
      env.open(storage => {
        initialize(storage);
        const original = Object.assign(new Error("снимок"), { code: "SQLITE_BUSY_SNAPSHOT" });
        const bad = poisoned(original);
        const target = method === "run" ? UPDATE_TITLE : SELECT_PARAM;
        const executed: StatementMethod[] = [];
        const restore = intercept((called, sql) => {
          if (sql === target) executed.push(called);
        });
        let caught: unknown;
        try {
          runGraphCommand(createUnitOfWork(storage.port, () => null), tx => {
            tx.run("UPDATE task SET rev=2 WHERE id='A'");
            if (method === "run") tx.run(target, bad.params);
            else if (method === "get") tx.get(target, bad.params);
            else tx.all(target, bad.params);
            return OK;
          });
        } catch (error) {
          caught = error;
        } finally {
          restore();
        }
        expect(caught).toBe(original);
        expect(bad.reads()).toBe(1);
        expect(executed).toEqual([]);
        unchanged(storage.port);
      });
    });
  }
}

// Происхождение: прямой throw из callback до SQL и после SELECT сохраняет тождество, в том числе с кодом драйвера.
for (const env of envs) {
  for (const code of [undefined, "SQLITE_BUSY_SNAPSHOT"]) {
    for (const afterSelect of [false, true]) {
      it(`P3A-07f B (${env.name}, код ${code ?? "нет"}, после SELECT ${afterSelect}): callback бросает свою ошибку, тождество сохраняется`, () => {
        env.open(storage => {
          initialize(storage);
          const original = code === undefined ? new Error("отказ обработчика") : Object.assign(new Error("отказ обработчика"), { code });
          let caught: unknown;
          try {
            runGraphCommand(createUnitOfWork(storage.port, () => null), tx => {
              tx.run("UPDATE task SET rev=2 WHERE id='A'");
              if (afterSelect) tx.all("SELECT ? AS n", [1]);
              throw original;
            });
          } catch (error) {
            caught = error;
          }
          expect(caught).toBe(original);
          unchanged(storage.port);
        });
      });
    }
  }
}

// Происхождение: тот же код от драйвера на CAS после подтверждённого отката → storage_busy, params={}, приращения 0.
for (const env of envs) {
  it(`P3A-07f C (${env.name}): BUSY_SNAPSHOT драйвера на CAS после отката → rejected/storage_busy, retryable=true`, () => {
    env.open(storage => {
      initialize(storage);
      const restore = intercept((method, sql) => {
        if (sql.startsWith("UPDATE meta")) throw Object.assign(new Error("снимок"), { code: "SQLITE_BUSY_SNAPSHOT" });
      });
      let outcome: unknown;
      try {
        outcome = runGraphCommand(createUnitOfWork(storage.port, () => null), tx => {
          tx.run("UPDATE task SET rev=2 WHERE id='A'");
          tx.run("UPDATE meta SET value=? WHERE key=?", ["1", "task_graph_rev:c"]);
          return OK;
        });
      } finally {
        restore();
      }
      expect(outcome).toEqual(busy);
      unchanged(storage.port);
    });
  });
}

// Происхождение: busy_timeout истёк до захвата записи → тот же отказ, callback не вызван. Только WAL: нужны два соединения.
it("P3A-07f C (WAL): истечение busy_timeout до захвата → storage_busy, callback 0", () => {
  withFileDatabases((first, second) => {
    initialize(first);
    second.port.get("PRAGMA busy_timeout = 25");
    let entered = 0;
    first.port.transaction(() => {
      const outcome = runGraphCommand(createUnitOfWork(second.port, () => null), () => {
        entered += 1;
        return OK;
      });
      expect(outcome).toEqual(busy);
    }, { immediate: true });
    expect(entered).toBe(0);
    unchanged(second.port);
  });
});

// Происхождение: BUSY при COMMIT → unknown/transaction_aborted; изменения откатаны.
for (const env of envs) {
  it(`P3A-07f E (${env.name}): BUSY при COMMIT → unknown/transaction_aborted, retryable=true`, () => {
    env.open(storage => {
      initialize(storage);
      const restore = intercept((method, sql) => {
        if (sql === "COMMIT") throw Object.assign(new Error("занято"), { code: "SQLITE_BUSY" });
      });
      let outcome: unknown;
      try {
        outcome = runGraphCommand(createUnitOfWork(storage.port, () => null), tx => {
          tx.run("UPDATE task SET rev=2 WHERE id='A'");
          return OK;
        });
      } finally {
        restore();
      }
      expect(outcome).toEqual(aborted);
      unchanged(storage.port);
    });
  });
}

// Успешный параметр 7: чтение одно; get и all для `SELECT ? AS n` дают {n:7} и [{n:7}].
for (const env of envs) {
  it(`P3A-07f F (${env.name}): параметр 7 читается один раз, get → {n:7}, all → [{n:7}]`, () => {
    env.open(storage => {
      const one = counted(7);
      expect(storage.port.get("SELECT ? AS n", one.params)).toEqual({ n: 7 });
      expect(one.reads()).toBe(1);
      const many = counted(7);
      expect(storage.port.all("SELECT ? AS n", many.params)).toEqual([{ n: 7 }]);
      expect(many.reads()).toBe(1);
    });
  });
}

// Отдельно на хосте: run с SELECT ? идёт через reader и читает параметр один раз.
it("P3A-07f F (хост): run с SELECT ? через reader читает параметр один раз", () => {
  const host = createStorageHost({ directory: false });
  const sql = createHostSql(host.storage);
  try {
    const seven = counted(7);
    expect(sql.port.run("SELECT ? AS n", seven.params)).toEqual({ changes: 0, lastInsertRowid: 0 });
    expect(seven.reads()).toBe(1);
  } finally {
    sql.release();
    host.dispose();
  }
});
