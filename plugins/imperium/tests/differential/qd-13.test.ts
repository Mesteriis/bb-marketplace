// QD-13. Эталон снят на 4ad660a0f38b08568bbfa25d39e67236426e02fa.
// Сбой по номеру обращения различает даже повторные чтения одного свойства.
import { expect, it } from "vitest";
import golden from "./qd-13.golden.json";
import { createHostSql, type HostSql, type SqlStorageSdk } from "../../src/adapters/bb/storage.ts";

type Probe = ReturnType<typeof probe>;
type Scenario = (sql: HostSql, p: Probe) => unknown;

function journalRows(sql: string, count: number | undefined) {
  if (sql === "SELECT id FROM main._bb_migrations ORDER BY id") return Array.from({ length: Number(count) }, (_, id) => ({ id }));
  if (!sql.startsWith("WITH journal_objects AS (")) return [{ n: 1 }];
  if (count === undefined) return [];
  const common = { catalog: "main", object: "table", kind: "table", wr: 0, strict: 0, fk: 0, hidden: 0, dflt_value: null };
  return [
    { ...common, cid: 0, name: "id", type: "INTEGER", notnull: 0, pk: 1 },
    { ...common, cid: 1, name: "applied_at", type: "INTEGER", notnull: 1, pk: 0 },
    { ...common, cid: 2, name: "statement_hash", type: "TEXT", notnull: 0, pk: 0 },
  ];
}

function probe(failAt: number, code: string, secondFailure: number) {
  const calls: string[] = [];
  let open = false;
  let abortOnCommit = false;
  let count: number | undefined;
  const record = (event: string) => {
    calls.push(event);
    if (calls.length === failAt || calls.length === secondFailure) throw Object.assign(new Error(event), { code });
  };
  function prepare(sql: string) {
    record("prepare " + sql);
    return {
      get reader() { record("reader " + sql); return sql.startsWith("SELECT"); },
      run(...args: unknown[]) {
        if (abortOnCommit && sql === "COMMIT") {
          open = false;
          record("run COMMIT[]");
          throw new Error("auto rollback");
        }
        record("run " + sql + JSON.stringify(args));
        if (sql === "BEGIN") open = true;
        if (sql === "COMMIT" || sql === "ROLLBACK") open = false;
        return { changes: 1, lastInsertRowid: 42n };
      },
      get(...args: unknown[]) {
        record("get " + sql + JSON.stringify(args));
        if (sql.includes("sqlite_master")) return count === undefined ? undefined : { present: 1 };
        return { n: count ?? 0 };
      },
      all(...args: unknown[]) {
        record("all " + sql + JSON.stringify(args));
        return journalRows(sql, count);
      },
    };
  }
  const handle = () => ({
    prepare,
    get inTransaction() { record("inTransaction " + open); return open; },
  });
  let current = handle();
  const storage = {
    database() { record("database"); return current; },
    migrate(db: unknown, statements: string[]) {
      record("migrate " + (db === current) + JSON.stringify(statements));
      count = statements.length;
    },
  } as unknown as SqlStorageSdk;
  return {
    storage, calls, record,
    replace() { current = handle(); },
    abortOnCommit() { abortOnCommit = true; },
    abort() { open = false; },
    active() { return open; },
  };
}

function outcome(fn: () => unknown) {
  try {
    const value = fn();
    return value === undefined ? { missing: true } : { value };
  } catch (error) {
    if (!(error instanceof Error)) return { thrown: String(error) };
    return { type: error.constructor.name, name: error.name, message: error.message, ...Object.fromEntries(Object.entries(error)) };
  }
}

const insert = "INSERT INTO t VALUES (?)";
const select = "SELECT ? AS n";
const scenarios: Record<string, Scenario> = {
  nested: ({ port }, p) => port.transaction(() => {
    p.record("outer");
    return port.transaction(() => {
      p.record("inner");
      return port.transaction(() => port.run(insert, [1]));
    });
  }),
  caught: ({ port }) => port.transaction(() => {
    const inner = outcome(() => port.transaction(() => { throw new Error("inner"); }));
    return [inner, port.all(select, [1])];
  }),
  uncaught: ({ port }) => port.transaction(() => port.transaction(() => { throw new Error("body"); })),
  queries: ({ port }, p) => {
    const first = [port.run(select, [0]), port.all(select, [1]), port.get(select, [null])];
    p.replace();
    return [first, port.all(select), port.run(insert, ["x"])];
  },
  migrations: ({ host }) => {
    const absent = host.appliedCount();
    host.apply([]);
    const zero = host.appliedCount();
    host.apply(["A"]);
    return [absent, zero, host.appliedCount()];
  },
  close: ({ port, release }) => port.transaction(() => release()),
  idle: ({ release }) => [release(), release()],
  autoRollback: ({ port }, p) => {
    p.abortOnCommit();
    return port.transaction(() => 1);
  },
  nonError: ({ host }, p) => {
    p.storage.migrate = () => { p.record("migrate"); throw "does not match the recorded statement"; };
    host.apply(["A"]);
  },
  released: ({ host, release, port }) => {
    release();
    return [outcome(() => host.apply([])), outcome(() => host.appliedCount()), outcome(() => port.get(select))];
  },
  commitFailure: ({ port }) => port.transaction(() => 1),
};

function interrupted(abort: boolean, close: boolean, throws: boolean): Scenario {
  return ({ port, release }, p) => port.transaction(() => {
    if (abort) p.abort();
    if (close) release();
    if (throws) throw new Error("body");
    for (const op of [() => port.run(insert), () => port.get(select), () => port.all(select), () => port.transaction(() => 1)]) {
      p.calls.push(JSON.stringify(outcome(op)));
    }
    return 0;
  });
}

function observe(scenario: Scenario, failAt = 0, code = "SQLITE_IOERR", secondFailure = 0) {
  const p = probe(failAt, code, secondFailure);
  const sql = createHostSql(p.storage);
  const result = outcome(() => scenario(sql, p));
  return { calls: p.calls, result, open: p.active() };
}

function migrationFailure(modified: boolean, code: unknown) {
  const p = probe(0, "", 0);
  const message = modified ? "does not match the recorded statement" : "failure";
  p.storage.migrate = () => {
    p.record("migrate");
    throw Object.assign(new Error(message), { code });
  };
  return { calls: p.calls, result: outcome(() => createHostSql(p.storage).host.apply(["A"])) };
}

function journal() {
  const rows: Record<string, unknown> = {};
  for (const [name, scenario] of Object.entries(scenarios)) {
    const success = observe(scenario);
    rows[name] = success;
    for (let i = 1; i <= success.calls.length; i++) rows[name + ":" + i] = observe(scenario, i);
  }
  for (let mask = 0; mask < 8; mask++) {
    rows["interrupt:" + mask] = observe(interrupted(Boolean(mask & 1), Boolean(mask & 2), Boolean(mask & 4)));
  }
  for (const code of ["SQLITE_ERROR", "SQLITE_CONSTRAINT_UNIQUE", "SQLITE_IOERR", 0]) {
    rows["modified:" + code] = migrationFailure(true, code);
    rows["failed:" + code] = migrationFailure(false, code);
  }
  for (let i = 9; i <= 13; i++) rows["commitRollback:" + i] = observe(scenarios.commitFailure, 8, "SQLITE_IOERR", i);
  return rows;
}

it("QD-13: журнал, результат и отказ совпадают с базой в каждой точке", () => {
  expect(journal()).toStrictEqual(golden);
});

it("QD-13: отказ COMMIT переводится в transaction_aborted, отказ оператора сохраняет класс", () => {
  expect(observe(scenarios.commitFailure, 8, "SQLITE_CONSTRAINT").result).toMatchObject({ code: "transaction_aborted" });
  expect(observe(scenarios.queries, 4, "SQLITE_READONLY_DBMOVED").result).toMatchObject({ name: "SqlReadOnlyError" });
  expect(observe(scenarios.queries, 4, "SQLITE_CONSTRAINT_UNIQUE").result).toMatchObject({ name: "SqlConstraintError" });
});

it("T716-01: run возвращает число и сохраняет старшие разряды lastInsertRowid", () => {
  const ids = [17n, 4294967297n];
  const statement = { reader: false, run: () => ({ changes: 1, lastInsertRowid: ids.shift() }) };
  const db = { prepare: () => statement };
  const { port } = createHostSql({ database: () => db } as unknown as SqlStorageSdk);
  expect(port.run(insert, [1]).lastInsertRowid).toBe(17);
  expect(port.run(insert, [2]).lastInsertRowid).toBe(4294967297);
});

it("T716-02: порядок миграций и новая внешняя транзакция после отката", () => {
  const p = probe(-1, "", -1);
  const { host, port } = createHostSql(p.storage);
  host.apply(["A", "B"]);
  expect(p.calls.filter(call => call.startsWith("migrate "))).toStrictEqual(['migrate true["A","B"]']);
  const error = new Error("body");
  expect(() => port.transaction(() => { throw error; })).toThrow(error);
  expect(port.transaction(() => 7)).toBe(7);
  expect(p.calls.filter(call => call.startsWith("run "))).toStrictEqual([
    "run BEGIN[]", "run ROLLBACK[]", "run BEGIN[]", "run COMMIT[]",
  ]);
});
