// P3C-04f (T235 Z-01, T234 D-02): отказ COMMIT продуктового адаптера хранения — TxAbortedError → unknown/transaction_aborted.
// Адаптер настоящий (`createHostSql` на двойнике хоста с better-sqlite3), тестовой обёртки порта нет: перевод делает продуктовый код.
// Ожидания — литералы из карточки P3C-04f и ADR-0006 §1.
import { afterAll, describe, expect, it } from "vitest";
import type { Guard } from "../../core/application/execute.ts";
import { createTestEvidence } from "../../../tests/support/ops-kit.ts";
import { OperationError, operationError } from "../../core/application/errors.ts";
import { createOperationRegistry } from "../../core/application/registry.ts";
import { runMigrations } from "../../core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { TxAbortedError } from "../../core/storage/sql-port.ts";
import { createUnitOfWork } from "../../core/storage/unit-of-work.ts";
import { createStorageHost, disposeStorageHosts, retainForWorker } from "../../../tests/support/fake-storage-host.ts";
import { createHostSql, type SqlStorageSdk } from "./storage.ts";

afterAll(() => disposeStorageHosts());

const id = (n: number) => `01930000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const OWNER = { kind: "user", id: "owner", via: "ui", assurance: "A2" } as const;
const env = (name: string) => ({
  command_id: id(1), name, scope: { project: "p1" }, payload: { id: "t1" }, issued_at: 1000, correlation_id: "corr-1",
});
const allow: Guard = () => ({ allowed: true });

function setup(wrapStorage?: (s: SqlStorageSdk) => SqlStorageSdk) {
  const h = createStorageHost();
  const sql = createHostSql(wrapStorage ? wrapStorage(h.storage) : h.storage);
  retainForWorker(sql);
  expect(runMigrations({ holdBreaking: false, port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  sql.port.run("PRAGMA foreign_keys = ON");
  sql.port.run("CREATE TABLE f_parent (id TEXT PRIMARY KEY)");
  sql.port.run("CREATE TABLE f_child (id TEXT PRIMARY KEY, pid TEXT REFERENCES f_parent(id) DEFERRABLE INITIALLY DEFERRED)");
  const registry = createOperationRegistry();
  let parent = "нет-такого-родителя";
  let calls = 0;
  registry.registerOperation("op.child", (ctx) => {
    calls += 1;
    ctx.tx.run("INSERT INTO f_child (id, pid) VALUES ('c1', ?)", [parent]);
    return { entityRefs: [{ type: "task", id: "t1", rev: 1 }], newRev: 1 };
  }, "task.create");
  registry.registerOperation("op.stmt", (ctx) => {
    ctx.tx.run("INSERT INTO task (id) VALUES ('broken')");
    return { entityRefs: [] };
  }, "task.create");
  registry.registerOperation("op.domain", () => { throw new OperationError(operationError("domain_rule", { rule: "x" })); }, "task.create");
  let n = 100;
  const app = createTestEvidence(sql).application({
    uow: createUnitOfWork(sql.port, () => null), registry, guard: allow, originNodeId: "node-1", now: () => 5000, newId: () => id(n++),
    reportPersistFailure: () => {},
  });
  const count = (t: string) => (sql.port.get(`SELECT COUNT(*) AS n FROM ${t}`) as { n: number }).n;
  return { sql, app, count, setParent: (p: string) => { parent = p; }, calls: () => calls };
}

describe("P3C-04f (1): отложенный внешний ключ, провалившийся при COMMIT, на настоящем адаптере", () => {
  it("TxAbortedError из транзакции; execute → unknown/transaction_aborted; command_log и строка-нарушитель отсутствуют", () => {
    const t = setup();
    const err = (() => { try { t.sql.port.transaction(() => t.sql.port.run("INSERT INTO f_child (id, pid) VALUES ('x', 'нет')")); } catch (e) { return e; } return undefined; })();
    expect(err).toBeInstanceOf(TxAbortedError);
    const r = t.app.execute(env("op.child"), OWNER);
    expect(r).toMatchObject({ status: "unknown", error: { code: "transaction_aborted", retryable: true } });
    expect(t.count("command_log")).toBe(0);
    expect(t.count("f_child")).toBe(0);
    expect(t.count("event")).toBe(0);
  });
  it("после появления родительской строки тот же конверт исполняется (ok), повтор отдаёт сохранённый исход", () => {
    const t = setup();
    expect(t.app.execute(env("op.child"), OWNER).status).toBe("unknown");
    t.sql.port.run("INSERT INTO f_parent (id) VALUES ('p1')");
    t.setParent("p1");
    const second = t.app.execute(env("op.child"), OWNER);
    expect(second.status).toBe("ok");
    expect(t.app.execute(env("op.child"), OWNER)).toEqual(second);
    expect(t.calls()).toBe(2);
    expect(t.count("command_log")).toBe(1);
    expect(t.count("f_child")).toBe(1);
  });
});

/**
 * Обёртка хэндла: один `Proxy` на хэндл хоста (иначе адаптер видит «новый» хэндл и сбрасывает кэш выражений — ADR-0002 §5а).
 * Настоящие выражения готовит хэндл двойника (он их удерживает); подменяется только текст из `failOn` — безъядерным объектом.
 * `prepared` считает вызовы `prepare` по тексту.
 */
function failingOn(failOn: ReadonlySet<string>, error: Error) {
  const prepared = new Map<string, number>();
  let proxy: object | undefined;
  let source: object | undefined;
  const wrap = (s: SqlStorageSdk): SqlStorageSdk => ({
    ...s,
    database: () => {
      const target = s.database();
      if (proxy && source === target) return proxy as ReturnType<SqlStorageSdk["database"]>;
      source = target;
      proxy = new Proxy(target, {
        get(t, property) {
          if (property === "prepare") {
            return (text: string) => {
              prepared.set(text, (prepared.get(text) ?? 0) + 1);
              if (!failOn.has(text)) return t.prepare(text);
              return { reader: false, run: () => { throw error; } };
            };
          }
          const v = Reflect.get(t, property, t);
          return typeof v === "function" ? v.bind(t) : v;
        },
      });
      return proxy as ReturnType<SqlStorageSdk["database"]>;
    },
  });
  return { wrap, prepared };
}

describe("P3C-04f (2): отказ COMMIT по SQLITE_IOERR", () => {
  const ioerr = () => Object.assign(new Error("disk I/O error"), { code: "SQLITE_IOERR" });
  it("TxAbortedError (не internal_error); execute → unknown/transaction_aborted; command_log пуст; порт откатан и пригоден", () => {
    const f = failingOn(new Set(["COMMIT"]), ioerr());
    const t = setup(f.wrap);
    const r = t.app.execute(env("op.child"), OWNER);
    expect(r).toMatchObject({ status: "unknown", error: { code: "transaction_aborted", retryable: true } });
    expect(t.count("command_log")).toBe(0);
    expect(t.count("task")).toBe(0);
    expect(t.sql.port.get("SELECT COUNT(*) AS n FROM f_child")).toEqual({ n: 0 });
  });
  it("обёртка не ломает кэш выражений адаптера: 5 одинаковых запросов → один prepare этого текста", () => {
    const f = failingOn(new Set(["COMMIT"]), ioerr());
    const t = setup(f.wrap);
    for (let i = 0; i < 5; i += 1) t.sql.port.get("SELECT 42 AS answer");
    expect(f.prepared.get("SELECT 42 AS answer")).toBe(1);
  });
});

describe("P3C-04f (M5): отказ RELEASE вложенной единицы", () => {
  it("исходная ошибка драйвера SQLITE_IOERR пробрасывается как есть — не TxAbortedError и не SqlConstraintError; внешняя запись откатана, порт пригоден", () => {
    const f = failingOn(new Set(["RELEASE sp1"]), Object.assign(new Error("disk I/O error"), { code: "SQLITE_IOERR" }));
    const t = setup(f.wrap);
    const err = (() => {
      try {
        t.sql.port.transaction(() => {
          t.sql.port.run("INSERT INTO f_parent (id) VALUES ('outer')");
          t.sql.port.transaction(() => t.sql.port.run("INSERT INTO f_parent (id) VALUES ('inner')"));
        });
      } catch (e) { return e; }
      return undefined;
    })();
    expect(err).toMatchObject({ message: "disk I/O error", code: "SQLITE_IOERR" });
    expect(err).not.toBeInstanceOf(TxAbortedError);
    expect(t.count("f_parent")).toBe(0);
    t.sql.port.transaction(() => t.sql.port.run("INSERT INTO f_parent (id) VALUES ('p9')"));
    expect(t.count("f_parent")).toBe(1);
  });
});

describe("P3C-04f (3): отказ оператора внутри транзакции остаётся сохраняемым constraint_violation", () => {
  it("INSERT без обязательных столбцов → rejected/constraint_violation, command_log = 1, повтор отдаёт тот же исход", () => {
    const t = setup();
    const first = t.app.execute(env("op.stmt"), OWNER);
    expect(first).toMatchObject({ status: "rejected", error: { code: "constraint_violation", retryable: false } });
    expect(t.count("command_log")).toBe(1);
    expect(t.app.execute(env("op.stmt"), OWNER)).toEqual(first);
  });
  it("доменный отказ до COMMIT: COMMIT не исполняется, исход rejected сохраняется", () => {
    const t = setup();
    expect(t.app.execute(env("op.domain"), OWNER)).toMatchObject({ status: "rejected", error: { code: "domain_rule" } });
    expect(t.count("command_log")).toBe(1);
  });
});
