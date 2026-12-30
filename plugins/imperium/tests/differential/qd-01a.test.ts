// QD-01a. Эталон снят на 8a451267c14ee903d42947a5439c22f1e3dbd558.
import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import golden from "./qd-01a.golden.json";
import { createUnitOfWork, InvalidArgument, openUnitCount, type Tx, type UnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import { SqlConstraintError, TxAbortedError, type SqlPort, type SqlReader } from "../../src/core/storage/sql-port.ts";

type Action = (unit: UnitOfWork, mark: (name: string) => void) => unknown;
type Options = { fail?: number; prior?: number; safe?: boolean; conflict?: boolean };

function capture(fn: () => unknown) {
  try {
    const value = fn();
    return value === undefined ? { returned: "undefined" } : { value };
  } catch (cause) {
    const error = cause as Error;
    return { thrown: error.constructor.name, name: error.name, message: error.message, ...Object.fromEntries(Object.entries(error)) };
  }
}

function statement(sql: string) {
  return sql.length < 1024 ? sql : "sha256:" + createHash("sha256").update(sql).digest("hex");
}

function probe(options: Options) {
  const calls: string[] = [];
  function mark(name: string) {
    calls.push(openUnitCount() + " " + name);
    if (calls.length === options.fail) throw new Error("Сбой " + name);
  }
  const port: SqlPort = {
    transaction(fn) {
      mark("begin");
      try {
        const value = fn();
        mark("commit");
        return value;
      } catch (error) {
        mark("rollback");
        throw error;
      }
    },
    run(sql, params) {
      mark("run " + statement(sql) + " " + JSON.stringify(params));
      return { changes: options.conflict ? 0 : 1, lastInsertRowid: 7 };
    },
    get<T>(sql: string, params?: readonly unknown[]) {
      mark("get " + statement(sql) + " " + JSON.stringify(params));
      if (sql === "PRAGMA query_only") return options.prior === undefined ? undefined : { query_only: options.prior } as T;
      return { id: 5 } as T;
    },
    all<T>(sql: string, params?: readonly unknown[]) {
      mark("all " + statement(sql) + " " + JSON.stringify(params));
      return [{ id: 6 }] as T[];
    },
  };
  const make = () => createUnitOfWork(port, () => {
    mark("safeMode");
    return options.safe ? "backup_required" : null;
  });
  return { calls, mark, make };
}

function observe(action: Action, options: Options = {}) {
  const { calls, mark, make } = probe(options);
  const result = capture(() => action(make(), mark));
  // В том числе различаем { value: undefined } и отсутствие поля.
  const encoded = JSON.stringify(result, (_, v) => v === undefined ? { $undefined: true } : v);
  return { calls, result: JSON.parse(encoded) as unknown, open: openUnitCount() };
}

const update = { table: "thing", key: { column: "id", value: "k" }, rev: 2, set: { b: null, a: 42 } };

function updateCase(mask: number): Action {
  const set: Record<string, number> = { value: 1 };
  if (mask & 4) set["invalid!"] = 1;
  if (mask & 8) set.rev = 2;
  const column = mask & 2 ? "bad key" : "id";
  if (mask & 16) set[column] = 3;
  return u => u.run(tx => tx.updateByRev({
    table: mask & 1 ? "bad table" : "thing", key: { column, value: 1 }, rev: 0, set: mask & 128 ? {} : set,
  }));
}

function lateUse(u: UnitOfWork, fail: boolean) {
  let saved!: Tx;
  let reader!: SqlReader;
  const write = capture(() => u.run(tx => {
    saved = tx;
    if (fail) throw new Error("запись");
  }));
  const read = capture(() => u.read(r => {
    reader = r;
    if (fail) throw new Error("чтение");
  }));
  return [write, read, capture(() => saved.run("BEGIN")), capture(() => saved.get("SELECT 1")),
    capture(() => saved.all("SELECT 1")), capture(() => saved.updateByRev(update)),
    capture(() => reader.get("PRAGMA")), capture(() => reader.all("SELECT 1"))];
}

const actions: Record<string, Action> = {
  write: (u, mark) => u.run(tx => {
    mark("body");
    tx.run("INSERT INTO thing VALUES (?)", [1]);
    tx.updateByRev(update);
    return [tx.get("SELECT ?", [2]), tx.all("SELECT ?", [3])];
  }),
  read: (u, mark) => u.read(r => {
    mark("body");
    return [r.get("SELECT ?", [4]), r.all("WITH t AS (SELECT 1) SELECT * FROM t")];
  }),
  empty: u => u.run(tx => tx.updateByRev({ ...update, set: {} })),
  constraint: u => u.run(() => { throw new SqlConstraintError("constraint"); }),
  aborted: u => u.run(() => { throw new TxAbortedError(); }),
  invalid: u => u.run(() => { throw new InvalidArgument("invalid", "reason"); }),
  unknown: u => u.run(() => { throw new TypeError("иная ошибка"); }),
  nested: u => u.run(() => u.run(tx => tx.get("SELECT 7"))),
  swallowed: u => u.run(tx => {
    const nested = u.run(() => { throw new InvalidArgument("первый", "one"); });
    new InvalidArgument("второй", "two");
    tx.run("DELETE FROM t");
    return nested;
  }),
  separate: (u, mark) => u.run(() => {
    const other = probe({});
    const result = other.make().run(() => { throw new InvalidArgument("другая база"); });
    mark(JSON.stringify(other.calls));
    return result;
  }),
  thenWrite: (u, mark) => u.run(() => ({ then: () => mark("disarm") })),
  thenRead: (u, mark) => u.read(() => ({ then: () => mark("disarm") })),
  closed: u => lateUse(u, false),
  closedOnError: u => lateUse(u, true),
};

const sqlCases = [
  "", "SELECT 1", "SELECT load_extension", "SELECT load_extension (1)", "SELECT LoAd_ExTeNsIoN\n(1)",
  "SELECT xload_extension()", "SELECT load_extension2()", "SELECT load_extension$()", "SELECT 1load_extension()",
  "SELECT 'load_extension()'", "SELECT 'it''s load_extension()'", "SELECT 'unclosed load_extension()",
  "SELECT /* load_extension() */ 42", "SELECT -- load_extension()\n1", "SELECT 1 -- load_extension()",
  "SELECT 1 /* load_extension()", "SELECT load_extension/*", "SELECT load_extension--no newline",
  "SELECT load_extension/**/ -- x\n /*y*/ (1)", "SELECT load_extension /*not call*/ + (1)",
  'SELECT "load_extension"()', 'SELECT "load_""extension"()', 'SELECT "load_extension()',
  "SELECT [LoAd_ExTeNsIoN] (1)", "SELECT [load_extension]]()", "SELECT [load_extension()",
  "SELECT `load_extension`()", "SELECT `load_``extension`()", "SELECT name, load_extension/**/()",
  "WITH t AS (SELECT load_extension()) SELECT * FROM t", "SELECT 1 UNION SELECT load_extension()",
  "SELECT 1; SELECT load_extension()", "SELECT 'x' || load_extension()", "SELECT -1 / 2", "SELECT \u00a0load_extension\t()",
  "/* a */ BEGIN load_extension()", "PRAGMA load_extension()", "EXPLAIN SELECT load_extension()", "ATTACH load_extension()",
  "SELECT " + "(".repeat(12000) + "load_extension()" + ")".repeat(12000),
  "SELECT load_extension" + " /**/--x\n".repeat(12000) + "()",
  "SELECT " + "'a''b',".repeat(12000) + "1",
  "SELECT " + "load_extension_x,".repeat(12000) + "load_extension()",
];

function journal() {
  const rows: Record<string, ReturnType<typeof observe>> = {};
  for (const [name, action] of Object.entries(actions)) {
    const baseline = observe(action);
    rows[name] = baseline;
    for (let fail = 1; fail <= baseline.calls.length; fail++) rows[name + ":" + fail] = observe(action, { fail });
  }
  for (const prior of [0, 1]) rows["prior:" + prior] = observe(actions.read, { prior, safe: true });
  for (let mask = 0; mask < 256; mask++) {
    rows["update:" + mask] = observe(updateCase(mask), { safe: Boolean(mask & 32), conflict: Boolean(mask & 64) });
  }
  for (const [i, sql] of sqlCases.entries()) {
    for (const method of ["run", "get", "all"] as const) {
      rows[method + ":" + i] = observe(u => u.run(tx => tx[method](sql)));
    }
    rows["reader:" + i] = observe(u => u.read(r => r.get(sql)));
  }
  return rows;
}

it("QD-01a: все входы, исходы и обращения совпадают с исходной версией", () => {
  const actual = journal();
  expect(Object.keys(actual)).toEqual(Object.keys(golden));
  for (const [key, row] of Object.entries(golden)) expect(actual[key], key).toStrictEqual(row);
});

it.each([
  "SELECT 'a''b', [LoAd_ExTeNsIoN] /* x */ -- y\n (1)",
  "SELECT 0 UNION SELECT load_extension/**/(2)",
  'WITH x AS (SELECT "load_extension"()) SELECT * FROM x',
])("QD-01a: отказ до обращения к порту для %s", sql => {
  const result = observe(u => u.run(tx => tx.get(sql)));
  expect(result.calls).toEqual(["0 safeMode", "1 begin", "1 rollback"]);
  expect(result.result).toMatchObject({ value: { ok: false, error: { code: "invalid_argument" } } });
});

it("QD-01a: удвоенные кавычки, комментарий и суффикс не образуют вызов", () => {
  const sql = 'SELECT "load_""extension"(), /* load_extension() */ load_extension$()';
  expect(observe(u => u.read(r => r.get(sql))).result).toEqual({ value: { id: 5 } });
});

it("QD-01a: из вложенного отказа сохраняется первая причина", () => {
  expect(observe(actions.swallowed).result).toEqual({
    value: { ok: false, error: { code: "invalid_argument", message: "первый", reason: "one" } },
  });
});

it("QD-01a: при конфликте ревизии нет следующего запроса", () => {
  expect(observe(actions.write, { conflict: true }).calls).toEqual([
    "0 safeMode", "1 begin", "1 body", "1 run INSERT INTO thing VALUES (?) [1]",
    '1 run UPDATE thing SET b = ?, a = ?, rev = rev + 1 WHERE id = ? AND rev = ? [null,42,"k",2]', "1 rollback",
  ]);
});
