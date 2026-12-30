import { describe, expect, it } from "vitest";
import { readTemplate } from "./backup-read-sql.ts";

const NAMES = "SELECT name FROM bk.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name";
const IDENTITY = "SELECT key, value FROM bk.meta WHERE key IN ('schema_version', 'instance_uuid')";

describe("P8-02e: точечные отказы (каждая строка принимается одной из мутаций T629)", () => {
  const reject: ReadonlyArray<readonly [string, string, number]> = [
    ["S1-dot: любой символ вместо точки после bk", NAMES.replace("bk.sqlite_master", "bkxsqlite_master"), 0],
    ["S2-dot: то же в COUNT", "SELECT COUNT(*) AS n FROM bkxtask", 0],
    ["S3-dot", IDENTITY.replace("bk.meta", "bkxmeta"), 0],
    ["S4-dot", "SELECT key FROM bkxmeta", 0],
    ["S5-dot", "SELECT key FROM bkxmeta WHERE key = ?", 1],
    ["S1-like: LIKE без NOT (обратная выборка)", NAMES.replace("NOT LIKE", "LIKE"), 0],
    ["S1-lit: иной образец LIKE", NAMES.replace("'sqlite\\_%'", "'x'"), 0],
    ["S1-col: иной столбец", NAMES.replace("SELECT name", "SELECT sql"), 0],
    ["S1-src: иная таблица bk", NAMES.replace("bk.sqlite_master", "bk.sqlite_schema"), 0],
    ["S3-v: иной первый ключ", IDENTITY.replace("'schema_version'", "'x'"), 0],
    ["S3-u: иной второй ключ", IDENTITY.replace("'instance_uuid'", "'x'"), 0],
    ["S3-col: иной список столбцов", IDENTITY.replace("SELECT key, value", "SELECT value, key"), 0],
    ["S3-in: LIKE вместо IN", IDENTITY.replace(" IN ", " LIKE "), 0],
    ["S4-tab: иная таблица", "SELECT key FROM bk.other", 0],
    ["S5-col: иной столбец", "SELECT value FROM bk.meta WHERE key = ?", 1],
    ["S5-op: иной оператор", "SELECT key FROM bk.meta WHERE key <> ?", 1],
  ];
  for (const [label, sql, params] of reject) it(label, () => expect(readTemplate(sql, params)).toBeNull());

  it("S2-dot2: имя таблицы в кавычках с переводом строки принимается как есть", () => {
    expect(readTemplate('SELECT COUNT(*) AS n FROM bk."a\nb"', 0)).toBe('SELECT COUNT(*) AS n FROM bk."a\nb"');
  });
});

describe("P8-02e: лишний символ в любом месте любого шаблона → null", () => {
  const accepted: ReadonlyArray<readonly [string, number, number]> = [
    [NAMES, 0, Infinity],
    ["SELECT COUNT(*) AS n FROM bk.task", 0, "SELECT COUNT(*) AS n FROM bk.".length - 1],
    [IDENTITY, 0, Infinity],
    ["SELECT key FROM bk.meta", 0, Infinity],
    ["SELECT key FROM bk.meta WHERE key = ?", 1, Infinity],
    ["SELECT integrity_check FROM pragma_integrity_check(NULL, 'bk')", 0, Infinity],
  ];
  const chars = ["x", ";", "-", "'", "(", ")", "\0", ",", "/", "="];
  for (const [sql, params, upTo] of accepted) {
    it(sql, () => {
      expect(readTemplate(sql, params)).toBe(sql);
      for (let at = 0; at <= Math.min(sql.length, upTo); at += 1) {
        for (const c of chars) {
          const mutated = sql.slice(0, at) + c + sql.slice(at);
          expect(readTemplate(mutated, params), `позиция ${at}: ${JSON.stringify(mutated)}`).toBeNull();
        }
      }
    });
  }
});

describe("P8-02e: имя таблицы в COUNT: лишнее вне имени отвергается", () => {
  const punct = [";", "-", "'", "(", ")", "\0", ",", "/", "=", "."];
  const base = "SELECT COUNT(*) AS n FROM bk.";
  for (const c of [...punct, "x"]) {
    it(`границы имени, вставка ${JSON.stringify(c)}`, () => {
      for (const name of ['"ab"', "task"]) {
        if (name === "task" && c === "x") continue; // xtask и taskx допустимы
        expect(readTemplate(base + c + name, 0), "до " + name).toBeNull();
        expect(readTemplate(base + name + c, 0), "после " + name).toBeNull();
      }
    });
  }
  for (const bad of ['""a"', '"a""', '""""a"', '"""""', '""a""', '"a"b"', '"ab', 'ab"', '1a', 'a-b', 'a b', '"a\0b"', '"\0"']) {
    it(`недопустимое имя ${JSON.stringify(bad)}`, () => expect(readTemplate(base + bad, 0)).toBeNull());
  }
  it("пустое имя в кавычках допустимо с P8-02d", () => {
    expect(readTemplate(base + '""', 0)).toBe('SELECT COUNT(*) AS n FROM bk.""');
  });
});
