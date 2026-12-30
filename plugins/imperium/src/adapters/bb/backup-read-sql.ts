// Закрытый перечень шаблонов чтения подключённой копии (P8-02d, ADR-0002 §4). Запрос принимается только при ПОЛНОМ
// совпадении (от начала до конца строки, после нормализации пробелов) с одним из шаблонов ниже; единственная изменяемая
// часть — имя таблицы копии в `COUNT(*)`. Значения передаются только связыванием (`?`), число параметров равно числу `?`.
// К базе уходит нормализованная строка, то есть ровно текст шаблона. Всё остальное отвергается до обращения к базе.

import { CHAIN_COLUMNS } from "../../core/storage/hash-chain.ts";

// Имя таблицы — идентификатор SQLite: простой или в двойных кавычках (внутри `""` — одна кавычка; имя может быть пустым;
// NUL недопустим). «?» внутри имени — часть имени, не параметр: арность задана шаблоном, а не подсчётом «?» в тексте.
const QUOTED = String.raw`"(?:[^"\u0000]|"")*"`;
const TABLE = String.raw`bk\.(?:${QUOTED}|[A-Za-z_][A-Za-z0-9_]*)`;

interface Template {
  readonly pattern: RegExp;
  /** Сколько значений связывается (число `?` вне имён). */
  readonly arity: number;
}

// Для схем до миграции 0012 формат 1 задан литералом. Произвольные выражения и столбцы порт не пропускает.
const CHAIN = CHAIN_COLUMNS.replace("hash_format", "(?:hash_format|1 AS hash_format)");
const JOURNAL: readonly Template[] = [
  { pattern: /^SELECT name FROM pragma_table_info\('event', 'bk'\) WHERE name = 'hash_format'$/, arity: 0 },
  { pattern: /^SELECT DISTINCT origin_node_id FROM bk\.event ORDER BY origin_node_id$/, arity: 0 },
  { pattern: /^SELECT key, value FROM bk\.meta WHERE substr\(key, 1, \?\) = \?$/, arity: 2 },
  { pattern: /^SELECT 1 AS found FROM bk\.event WHERE origin_node_id = \? AND origin_seq <= \? AND (?:hash_format|1) = \? LIMIT 1$/, arity: 3 },
  { pattern: new RegExp(`^SELECT ${CHAIN} FROM bk\\.event WHERE origin_node_id = \\? AND origin_seq = \\?$`), arity: 2 },
  { pattern: new RegExp(`^SELECT ${CHAIN} FROM bk\\.event WHERE origin_node_id = \\? AND origin_seq > \\? ORDER BY origin_seq ASC$`), arity: 2 },
];

const TEMPLATES: readonly Template[] = [
  ...JOURNAL,
  { pattern: /^SELECT name FROM bk\.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name$/, arity: 0 },
  { pattern: new RegExp(`^SELECT COUNT\\(\\*\\) AS n FROM ${TABLE}$`), arity: 0 },
  { pattern: /^SELECT key, value FROM bk\.meta WHERE key IN \('schema_version', 'instance_uuid'\)$/, arity: 0 },
  { pattern: /^SELECT key FROM bk\.meta$/, arity: 0 },
  { pattern: /^SELECT key FROM bk\.meta WHERE key = \?$/, arity: 1 },
  { pattern: /^SELECT integrity_check FROM pragma_integrity_check\(NULL, 'bk'\)$/, arity: 0 },
];

/** Пробельные символы — только ASCII (пробел, табуляция, CR, LF, FF, VT): юникодные пробелы нормализацией не считаются. */
const SPACE = "[ \\t\\r\\n\\f\\v]";
const edges = new RegExp(`^${SPACE}+|${SPACE}+$`, "g");
const runs = new RegExp(`(${QUOTED})|${SPACE}+`, "g");

/** Пробелы по краям убираются, внутри вне имён в кавычках сводятся к одному; имя в кавычках остаётся как есть. */
const collapse = (sql: string): string => sql.replace(edges, "").replace(runs, (m, quoted?: string) => quoted ?? " ");

/**
 * Нормализованный текст запроса, если он совпал с шаблоном из перечня и число параметров равно арности шаблона; иначе `null`.
 * Чистая функция: базы не касается.
 */
export function readTemplate(sql: string, paramCount: number): string | null {
  const text = collapse(sql);
  const found = TEMPLATES.find((t) => t.pattern.test(text));
  return found !== undefined && found.arity === paramCount ? text : null;
}
