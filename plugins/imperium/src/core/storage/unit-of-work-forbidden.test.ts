// P3A-06c: ATTACH, DETACH, VACUUM и load_extension недоступны в Tx.run/get/all и в read (C-STO-1, T323 N-1).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { fileExists, makeTempDir, removeTempDirs } from "../../../tests/support/backup-files.ts";
import { SqlReadOnlyError } from "./sql-port.ts";
import { createUnitOfWork, type UnitOfWork } from "./unit-of-work.ts";

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  uow = createUnitOfWork(st.port, () => null);
  st.port.run("CREATE TABLE thing (id TEXT PRIMARY KEY, attach_x TEXT, vacuum_count INTEGER)");
});
afterEach(() => {
  st.close();
  removeTempDirs();
});

const aliases = () => st.port.all<{ name: string }>("PRAGMA database_list").map((r) => r.name);
type Method = "run" | "get" | "all";
const METHODS: Method[] = ["run", "get", "all"];
const call = (tx: Parameters<Parameters<UnitOfWork["run"]>[0]>[0], m: Method, sql: string, params?: string[]) => tx[m](sql, params);

describe("запрещённые ведущие операторы", () => {
  const cases: [string, boolean][] = [
    ["ATTACH DATABASE ? AS x", true],
    [" ; attach database ? as x", true],
    ["EXPLAIN ATTACH DATABASE ? AS x", true],
    ["/* c */ -- y\nATTACH DATABASE ? AS x", true],
    ["DETACH DATABASE x", false],
    ["detach x", false],
    ["VACUUM INTO ?", true],
    ["vacuum", false],
    [";;VACUUM main INTO ?", true],
  ];
  for (const m of METHODS) {
    it.each(cases)(`tx.${m}(%j) → invalid_argument до порта, файла нет, алиаса нет`, (sql, withParam) => {
      const dir = makeTempDir();
      const path = `${dir}/ext.db`;
      const r = uow.run((tx) => {
        call(tx, m, sql, withParam ? [path] : undefined);
      });
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error.code).toBe("invalid_argument");
      expect(fileExists(path)).toBe(false);
      expect(aliases()).toEqual(["main"]);
    });
  }

  it("запись, сделанная до отказа, откатывается", () => {
    const r = uow.run((tx) => {
      tx.run("INSERT INTO thing (id) VALUES ('a')");
      tx.run("VACUUM");
    });
    expect(!r.ok && r.error.code).toBe("invalid_argument");
    expect(st.port.get("SELECT COUNT(*) AS n FROM thing")).toEqual({ n: 0 });
  });

  it("read отвергает ATTACH/DETACH/VACUUM (не SELECT) до порта", () => {
    const path = `${makeTempDir()}/ext.db`;
    for (const sql of ["ATTACH DATABASE ? AS x", "DETACH x", "VACUUM INTO ?", "vacuum"]) {
      expect(() => uow.read((r) => r.get(sql, [path]))).toThrow(SqlReadOnlyError);
    }
    expect(fileExists(path)).toBe(false);
    expect(aliases()).toEqual(["main"]);
  });
});

describe("load_extension", () => {
  const bad = [
    "SELECT load_extension('x')",
    "select LOAD_EXTENSION ( 'x' )",
    "SELECT 1 WHERE load_extension/**/('x')",
    "SELECT\nload_extension\n('x')",
    "SELECT load_extension('x', 'y')",
    "SELECT \"load_extension\"('x')",
    "SELECT [load_extension]('x')",
    "SELECT `load_extension`('x')",
    "WITH c AS (SELECT load_extension('x')) SELECT * FROM c",
    "SELECT 'a' || load_extension('x')",
    "SELECT 1 -- c\n, load_extension('x')",
    "SELECT 'it''s', load_extension('x')",
  ];
  for (const m of ["get", "all"] as const) {
    it.each(bad)(`tx.${m}(%j) → invalid_argument`, (sql) => {
      const r = uow.run((tx) => {
        call(tx, m, sql);
      });
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error.code).toBe("invalid_argument");
    });
  }
  it("tx.run с load_extension в INSERT … SELECT → invalid_argument", () => {
    const r = uow.run((tx) => tx.run("INSERT INTO thing (id) SELECT load_extension('x')"));
    expect(!r.ok && r.error.code).toBe("invalid_argument");
  });
  it.each(bad)("read(%j) отвергается до порта", (sql) => {
    expect(() => uow.read((r) => r.get(sql))).toThrow(SqlReadOnlyError);
  });
});

describe("ложных срабатываний нет", () => {
  const ok = [
    "SELECT 'ATTACH' AS word",
    "SELECT 'load_extension(' AS word",
    "SELECT 'VACUUM; DETACH' AS word",
    "SELECT attach_x, vacuum_count FROM thing",
    "SELECT 1 AS detach",
    "SELECT 1 -- ATTACH\n",
    "SELECT 1 /* load_extension('x') */",
    "SELECT 1 AS load_extension",
    "SELECT \"attach_x\" FROM thing",
    "SELECT 'it''s load_extension(' AS w",
    "SELECT 1 AS \"load_extension\"",
  ];
  it.each(ok)("tx.get(%j) доходит до порта", (sql) => {
    const r = uow.run((tx) => tx.get(sql));
    expect(r.ok).toBe(true);
  });
  it.each(ok)("read(%j) проходит", (sql) => {
    expect(() => uow.read((r) => r.get(sql))).not.toThrow();
  });
  it("tx.run: INSERT с колонками attach_x и vacuum_count", () => {
    const r = uow.run((tx) => tx.run("INSERT INTO thing (id, attach_x, vacuum_count) VALUES ('a', 'ATTACH', 1)"));
    expect(r.ok).toBe(true);
  });
});

describe("порт копии (P8-02) исполняет эти операторы минуя Tx", () => {
  it("VACUUM INTO, ATTACH, DETACH через порт работают", () => {
    const file = `${makeTempDir()}/b.db`;
    st.port.run("VACUUM INTO ?", [file]);
    expect(fileExists(file)).toBe(true);
    st.port.run("ATTACH DATABASE ? AS bk", [file]);
    expect(aliases()).toContain("bk");
    st.port.run("DETACH DATABASE bk");
    expect(aliases()).toEqual(["main"]);
  });
});
