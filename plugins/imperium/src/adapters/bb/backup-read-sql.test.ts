// T606: закрытый перечень шаблонов чтения копии. Принимаемые строки и их нормализованный вид — литералы; отвергаемые — по
// классам мутаций (снятие якоря, лишний символ, другой регистр, иное имя, иной источник, обрыв), каждая обязана дать null.
import { describe, expect, it } from "vitest";
import { readTemplate } from "./backup-read-sql.ts";

const NAMES = "SELECT name FROM bk.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name";
const COUNT = "SELECT COUNT(*) AS n FROM bk.task";
const IDENTITY = "SELECT key, value FROM bk.meta WHERE key IN ('schema_version', 'instance_uuid')";
const KEYS = "SELECT key FROM bk.meta";
const ONE_KEY = "SELECT key FROM bk.meta WHERE key = ?";
const INTEGRITY = "SELECT integrity_check FROM pragma_integrity_check(NULL, 'bk')";

describe("readTemplate: принимаемые формы (нормализованный текст — литерал)", () => {
  const accepted: ReadonlyArray<readonly [string, string, number, string]> = [
    ["имена таблиц", NAMES, 0, NAMES],
    ["COUNT, простое имя", COUNT, 0, COUNT],
    ["COUNT, имя в кавычках", 'SELECT COUNT(*) AS n FROM bk."we""ird"', 0, 'SELECT COUNT(*) AS n FROM bk."we""ird"'],
    ["COUNT, имя из подчёркивания и цифр", "SELECT COUNT(*) AS n FROM bk._t_1", 0, "SELECT COUNT(*) AS n FROM bk._t_1"],
    ["идентичность", IDENTITY, 0, IDENTITY],
    ["все ключи", KEYS, 0, KEYS],
    ["один ключ, параметр", ONE_KEY, 1, ONE_KEY],
    ["целостность", INTEGRITY, 0, INTEGRITY],
    ["пробелы по краям и переносы строк сводятся к одному пробелу", "  SELECT\n\tkey   FROM\r\n bk.meta  ", 0, KEYS],
    ["пробелы внутри имени в кавычках сохраняются", 'SELECT COUNT(*) AS n FROM bk."a  b"', 0, 'SELECT COUNT(*) AS n FROM bk."a  b"'],
  ];
  for (const [label, sql, params, expected] of accepted) {
    it(label, () => expect(readTemplate(sql, params)).toBe(expected));
  }
});

describe("readTemplate: имена таблиц — идентификаторы SQLite (T628-01, T628-02, T627-02…04)", () => {
  const count = (quoted: string): string => `SELECT COUNT(*) AS n FROM bk.${quoted}`;
  const names: ReadonlyArray<readonly [string, string]> = [
    ["знак вопроса внутри имени — часть имени", '"item?"'], ["пустое имя", '""'], ["удвоенная кавычка", '"we""ird"'],
    ["точка", '"a.b"'], ["пробел", '"a b"'], ["два пробела подряд", '"a  b"'], ["юникод", '"таблица_é"'], ["только кавычка", '""""'],
    ["юникодный пробел внутри имени сохраняется", '"a\u00a0b"'], ["перевод строки внутри имени сохраняется", '"a\nb"'],
  ];
  for (const [label, quoted] of names) {
    it(`${label}: принято без параметров, текст без изменений`, () => expect(readTemplate(count(quoted), 0)).toBe(count(quoted)));
    it(`${label}: с лишним параметром — null (арность задана шаблоном, а не числом «?» в тексте)`, () => expect(readTemplate(count(quoted), 1)).toBeNull());
  }
  it("NUL внутри имени → null", () => {
    expect(readTemplate(count('"a\0b"'), 0)).toBeNull();
    expect(readTemplate(count('"\0"'), 0)).toBeNull();
  });
  it("«?» вне имени по-прежнему параметр: в COUNT его нет, у одного ключа он один", () => {
    expect(readTemplate("SELECT COUNT(*) AS n FROM bk.task WHERE a = ?", 1)).toBeNull();
    expect(readTemplate(ONE_KEY, 1)).toBe(ONE_KEY);
  });
  for (const [code, ch] of [["U+00A0", "\u00a0"], ["U+2003", "\u2003"], ["U+202F", "\u202f"], ["U+FEFF", "\ufeff"], ["U+3000", "\u3000"], ["U+0085", "\u0085"], ["U+2028", "\u2028"]] as const) {
    it(`юникодный пробел ${code} вместо пробела, в начале и в конце → null`, () => {
      expect(readTemplate(`SELECT${ch}key FROM bk.meta`, 0)).toBeNull();
      expect(readTemplate(`${ch}SELECT key FROM bk.meta`, 0)).toBeNull();
      expect(readTemplate(`SELECT key FROM bk.meta${ch}`, 0)).toBeNull();
    });
  }
  it("ASCII-пробельные (пробел, табуляция, CR, LF, FF, VT) нормализуются", () => {
    expect(readTemplate("SELECT\t\r\n\f\vkey FROM bk.meta", 0)).toBe("SELECT key FROM bk.meta");
  });
});

describe("readTemplate: отказ (null)", () => {
  const reject: ReadonlyArray<readonly [string, string, number]> = [
    // якоря: что-либо до начала и после конца
    ["префикс", `x ${KEYS}`, 0], ["префикс-комментарий", `/**/${KEYS}`, 0], ["суффикс-слово", `${KEYS} x`, 0],
    ["суффикс «;»", `${KEYS};`, 0], ["суффикс-комментарий", `${KEYS} --`, 0], ["суффикс-комментарий блочный", `${KEYS} /* x */`, 0],
    ["суффикс NUL", `${KEYS}\0`, 0], ["префикс NUL", `\0${KEYS}`, 0], ["второй оператор", `${KEYS}; SELECT 1`, 0],
    ["перевод строки и второй оператор", `${KEYS}\nDROP TABLE x`, 0],
    ["суффикс у имён таблиц", `${NAMES} LIMIT 1`, 0], ["суффикс у COUNT", `${COUNT} WHERE 1 = 1`, 0],
    ["суффикс у идентичности", `${IDENTITY} OR 1 = 1`, 0], ["суффикс у одного ключа", `${ONE_KEY} AND value = ?`, 1],
    ["суффикс у целостности", `${INTEGRITY} LIMIT 1`, 0], ["префикс у целостности", `x ${INTEGRITY}`, 0],
    // регистр и иные символы
    ["строчные буквы", KEYS.toLowerCase(), 0], ["смешанный регистр ключевых слов", "Select key From bk.meta", 0],
    ["иной регистр pragma", "SELECT integrity_check FROM PRAGMA_INTEGRITY_CHECK(NULL, 'bk')", 0],
    ["иной регистр NULL", "SELECT integrity_check FROM pragma_integrity_check(null, 'bk')", 0],
    ["иной регистр алиаса bk", "SELECT key FROM BK.meta", 0],
    // списки выбора и условия
    ["иной столбец", "SELECT value FROM bk.meta", 0], ["звёздочка", "SELECT * FROM bk.meta", 0], ["пустой список", "SELECT FROM bk.meta", 0],
    ["вложенная выборка в списке", "SELECT (SELECT 1) FROM bk.meta", 0], ["функция в списке", "SELECT load_extension('x') FROM bk.meta", 0],
    ["функция readfile", "SELECT readfile('/etc/passwd') FROM bk.meta", 0], ["функция в кавычках", 'SELECT "load_extension"(\'x\') FROM bk.meta', 0],
    ["иной ключ в WHERE", "SELECT key FROM bk.meta WHERE key = 'a'", 0], ["WHERE с двумя параметрами", "SELECT key FROM bk.meta WHERE key = ? AND value = ?", 2],
    ["WHERE без параметра в строке, но с параметром снаружи", "SELECT key FROM bk.meta WHERE key = 'x'", 1],
    ["подзапрос в IN", "SELECT key FROM bk.meta WHERE key IN (SELECT 1)", 0],
    ["иные значения IN", "SELECT key, value FROM bk.meta WHERE key IN ('a', 'b')", 0],
    ["IN с одним значением", "SELECT key, value FROM bk.meta WHERE key IN ('schema_version')", 0],
    ["IN в другом порядке", "SELECT key, value FROM bk.meta WHERE key IN ('instance_uuid', 'schema_version')", 0],
    ["число с дробью", "SELECT key FROM bk.meta WHERE key = 1.5", 0], ["сравнение <", "SELECT key FROM bk.meta WHERE key < 1", 0],
    ["конкатенация ||", "SELECT key FROM bk.meta WHERE a || b = 'x'", 0], ["минус", "SELECT key - 1 FROM bk.meta", 0],
    // источник
    ["main.meta", "SELECT key FROM main.meta", 0], ["без схемы", "SELECT key FROM meta", 0], ["temp.meta", "SELECT key FROM temp.meta", 0],
    ["bk с числом", "SELECT key FROM bk.1", 0], ["bk со строкой", "SELECT key FROM bk.'x'", 0], ["bk без имени", "SELECT key FROM bk.", 0],
    ["имя таблицы с суффиксом-точкой", "SELECT COUNT(*) AS n FROM bk.task.x", 0], ["две таблицы", "SELECT COUNT(*) AS n FROM bk.a, main.b", 0],
    ["имя в кавычках не закрыто", 'SELECT COUNT(*) AS n FROM bk."meta', 0],
    ["имя таблицы начинается с цифры", "SELECT COUNT(*) AS n FROM bk.1task", 0],
    ["COUNT другого столбца", "SELECT COUNT(key) AS n FROM bk.task", 0], ["COUNT без AS", "SELECT COUNT(*) FROM bk.task", 0],
    ["COUNT с другим алиасом", "SELECT COUNT(*) AS m FROM bk.task", 0],
    ["sqlite_master из main", "SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name", 0],
    ["имена таблиц без ORDER BY", "SELECT name FROM bk.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'", 0],
    ["имена таблиц с иным типом", "SELECT name FROM bk.sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name", 0],
    ["имена таблиц без ESCAPE", "SELECT name FROM bk.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ORDER BY name", 0],
    // pragma
    ["pragma для main", "SELECT integrity_check FROM pragma_integrity_check(NULL, 'main')", 0],
    ["pragma с первым аргументом", "SELECT integrity_check FROM pragma_integrity_check('x', 'bk')", 0],
    ["pragma без закрывающей скобки", "SELECT integrity_check FROM pragma_integrity_check(NULL, 'bk'", 0],
    ["pragma без аргументов", "SELECT integrity_check FROM pragma_integrity_check", 0],
    ["иная pragma", "SELECT integrity_check FROM pragma_table_info(NULL, 'bk')", 0],
    ["pragma с хвостом имени", "SELECT integrity_check FROM pragma_integrity_check1(NULL, 'bk')", 0],
    ["pragma с префиксом имени", "SELECT integrity_check FROM xpragma_integrity_check(NULL, 'bk')", 0],
    ["иной столбец pragma", "SELECT * FROM pragma_integrity_check(NULL, 'bk')", 0],
    ["присваивающая PRAGMA", "PRAGMA writable_schema = 1", 0], ["PRAGMA-оператор", "PRAGMA bk.integrity_check", 0],
    // иные операторы
    ["UPDATE ... FROM", "UPDATE x SET a = 1 FROM bk.meta", 0], ["DROP", "DROP TABLE x", 0], ["ATTACH", "ATTACH DATABASE ? AS other", 1],
    ["INSERT", "INSERT INTO meta VALUES (1)", 0], ["DELETE", "DELETE FROM bk.meta", 0], ["пусто", "", 0], ["пробелы", "   ", 0],
    ["обрыв после SELECT", "SELECT", 0], ["обрыв после FROM", "SELECT key FROM", 0], ["обрыв в ORDER", "SELECT name FROM bk.sqlite_master ORDER", 0],
    ["UNION", `${KEYS} UNION SELECT value FROM bk.meta`, 0], ["JOIN", `${KEYS} JOIN main.meta`, 0], ["WITH", `WITH x AS (SELECT 1) ${KEYS}`, 0],
    ["VALUES", "VALUES (1)", 0], ["INTERSECT", `${KEYS} INTERSECT SELECT 1`, 0], ["EXCEPT", `${KEYS} EXCEPT SELECT 1`, 0],
  ];
  for (const [label, sql, params] of reject) {
    it(label, () => expect(readTemplate(sql, params)).toBeNull());
  }

  // Якоря: каждый из шести шаблонов отвергает любой символ или слово до начала и после конца (входы — по шаблону, ожидание — null).
  const TEMPLATES: ReadonlyArray<readonly [string, string, number]> = [
    ["имена таблиц", NAMES, 0], ["COUNT", COUNT, 0], ["идентичность", IDENTITY, 0], ["все ключи", KEYS, 0], ["один ключ", ONE_KEY, 1], ["целостность", INTEGRITY, 0],
  ];
  for (const [label, sql, params] of TEMPLATES) {
    for (const [what, prefix, suffix] of [["слово", "x ", " x"], ["точка с запятой", "; ", ";"], ["комментарий", "-- ", " --"], ["скобка", "(", ")"], ["NUL", "\0", "\0"]] as const) {
      it(`${label}: лишнее до начала (${what}) → null`, () => expect(readTemplate(prefix + sql, params)).toBeNull());
      it(`${label}: лишнее после конца (${what}) → null`, () => expect(readTemplate(sql + suffix, params)).toBeNull());
    }
    it(`${label}: строчные буквы → null`, () => expect(readTemplate(sql.toLowerCase(), params)).toBeNull());
  }

  // Входы мутационной проверки T553 (G01–G41): каждый обязан отвергаться, включая строчные ключевые слова (G41).
  const T553_INPUTS = [
    "SELECT key FROM bk.meta WHERE a = 1; DROP TABLE x", "SELECT key FROM bk.meta WHERE key = 'a' -- x", "SELECT key - 1 FROM bk.meta",
    "SELECT key /* x */ FROM bk.meta", "SELECT key FROM bk.meta WHERE a < 1", "SELECT key FROM bk.meta WHERE a || b = 'x'",
    "SELECT * FROM pragma_integrity_check(NULL, 'main')", "SELECT * FROM pragma_integrity_check('x', 'bk')", "SELECT * FROM pragma_integrity_check(NULL, 'bk'",
    "SELECT key FROM bk.1", "SELECT key FROM bk.'x'", "SELECT * FROM pragma_integrity_check1(NULL, 'bk')", "SELECT * FROM xpragma_integrity_check(NULL, 'bk')",
    "SELECT * FROM PRAGMA_INTEGRITY_CHECK(NULL, 'bk')", "SELECT key FROM bk.meta WHERE x = 1 JOIN y", "SELECT key FROM bk.meta WHERE x = 1 UNION y",
    "SELECT key FROM bk.meta WHERE x = 1 INTERSECT y", "SELECT key FROM bk.meta WHERE x = 1 EXCEPT y", "SELECT key FROM bk.meta WHERE x = 1 WITH y",
    "SELECT key FROM bk.meta WHERE x = 1 VALUES y", "SELECT key FROM bk.meta WHERE key IN (SELECT 1)", "SELECT key FROM bk.meta WHERE a IS DISTINCT FROM b",
    "SELECT readfile('/etc/passwd') FROM bk.meta", "SELECT t.key FROM bk.meta", "SELECT key FROM bk.meta WHERE key IN (1) INTERSECT SELECT 1",
    "SELECT key FROM bk.meta LIMIT 1", "SELECT key FROM bk.meta x", "UPDATE x SET a = 1 FROM bk.meta", "SELECT FROM bk.meta", "SELECT 1 FROM",
    "SELECT key FROM bk.meta WHERE key = 1.5", "select key from bk.meta",
  ];
  for (const input of T553_INPUTS) it(`вход T553 ${JSON.stringify(input)} → null`, () => expect(readTemplate(input, 0)).toBeNull());

  it("COUNT: источник — только схема bk (main, temp, без схемы, любое слово перед точкой → null)", () => {
    for (const schema of ["main", "temp", "other", "BK", "bk2", "xbk"]) expect(readTemplate(`SELECT COUNT(*) AS n FROM ${schema}.task`, 0), schema).toBeNull();
    expect(readTemplate("SELECT COUNT(*) AS n FROM task", 0)).toBeNull();
  });

  it("число параметров обязано совпадать с числом `?`", () => {
    expect(readTemplate(ONE_KEY, 0)).toBeNull();
    expect(readTemplate(ONE_KEY, 2)).toBeNull();
    expect(readTemplate(KEYS, 1)).toBeNull();
    expect(readTemplate(ONE_KEY, 1)).toBe(ONE_KEY);
  });
});
