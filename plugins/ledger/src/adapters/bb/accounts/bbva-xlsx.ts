// BBVA «Últimos movimientos» and period exports (XLSX). Identifiers repeat the rule of the earlier import script, so
// operations already loaded keep their identity: sha256 of Python's json.dumps of the row, first 32 hex digits.
import { createHash } from "node:crypto";
import { AccountError } from "../../../core/accounts/model.ts";
import { maskCards, type AccountStatement } from "../../../core/accounts/statement.ts";
import type { BankOperation } from "../../../core/reconciliation/csv.ts";
import { readZip } from "./zip-reader.ts";

type Cell = { number: string } | { text: string };
const titles = ["F.Valor", "Fecha", "Concepto", "Movimiento", "Importe", "Divisa", "Disponible", "Divisa", "Observaciones"];
const invalid = (message: string) => new AccountError("invalid", message);

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** XML entities, then Excel's `_xHHHH_` escapes of characters XML cannot hold (as openpyxl reads them). */
const decode = (text: string) => text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) =>
  name[0] === "#" ? String.fromCodePoint(Number.parseInt(name.slice(name[1] === "x" || name[1] === "X" ? 2 : 1),
    name[1] === "x" || name[1] === "X" ? 16 : 10)) : entities[name] ?? whole)
  .replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
const attribute = (attributes: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes)?.[1];

/** Bounds the reading of one workbook: element count and wall time. */
function budget(maxElements = 2_000_000, maxMs = 5_000) {
  const deadline = Date.now() + maxMs;
  let count = 0;
  return () => {
    if (++count > maxElements || (count % 1024 === 0 && Date.now() > deadline)) {
      throw invalid("Файл выписки слишком большой или сложный для разбора.");
    }
  };
}
type Tick = ReturnType<typeof budget>;

/**
 * Elements `<name …>inner</name>` or `<name …/>` in document order, found in one forward pass: every search starts
 * after the previous element, so unclosed tags cannot make the reading quadratic. An unclosed element is refused.
 */
function* elements(xml: string, name: string, tick: Tick): Generator<{ attributes: string; inner: string }> {
  const open = `<${name}`;
  const close = `</${name}>`;
  let at = 0;
  for (;;) {
    let start = xml.indexOf(open, at);
    while (start >= 0 && !/[\s>/]/.test(xml[start + open.length] ?? "")) start = xml.indexOf(open, start + open.length);
    if (start < 0) return;
    tick();
    const tagEnd = xml.indexOf(">", start);
    if (tagEnd < 0) throw invalid("Файл выписки повреждён: элемент не закрыт.");
    const selfClosing = xml[tagEnd - 1] === "/";
    const attributes = xml.slice(start + open.length, selfClosing ? tagEnd - 1 : tagEnd);
    if (selfClosing) {
      at = tagEnd + 1;
      yield { attributes, inner: "" };
      continue;
    }
    const end = xml.indexOf(close, tagEnd + 1);
    if (end < 0) throw invalid("Файл выписки повреждён: элемент не закрыт.");
    at = end + close.length;
    yield { attributes, inner: xml.slice(tagEnd + 1, end) };
  }
}

/** Text runs of a string item, without phonetic hints (`<rPh>`). */
function runs(xml: string, tick: Tick) {
  let plain = "";
  let at = 0;
  for (;;) {
    const start = xml.indexOf("<rPh", at);
    if (start < 0) break;
    const end = xml.indexOf("</rPh>", start);
    if (end < 0) throw invalid("Файл выписки повреждён: элемент не закрыт.");
    tick();
    plain += xml.slice(at, start);
    at = end + "</rPh>".length;
  }
  plain += xml.slice(at);
  let text = "";
  for (const run of elements(plain, "t", tick)) text += decode(run.inner);
  return text;
}

function sheetPath(files: Map<string, Buffer>, tick: Tick) {
  const workbook = files.get("xl/workbook.xml")?.toString("utf8") ?? "";
  const first = elements(workbook, "sheet", tick).next().value?.attributes;
  const relation = first && attribute(first, "r:id");
  const relations = files.get("xl/_rels/workbook.xml.rels")?.toString("utf8") ?? "";
  for (const { attributes } of elements(relations, "Relationship", tick)) {
    if (relation && attribute(attributes, "Id") === relation) {
      const target = attribute(attributes, "Target") ?? "";
      return target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    }
  }
  return [...files.keys()].filter(name => /^xl\/worksheets\/[^/]+\.xml$/.test(name)).sort()[0];
}

function columnIndex(reference: string) {
  const letters = /^[A-Z]+/.exec(reference)?.[0] ?? "";
  return [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

/** Rows of the first worksheet, cells by column (A = 0). */
export function workbookRows(bytes: Uint8Array): Cell[][] {
  const files = readZip(bytes, { maxEntryBytes: 64 * 1024 * 1024, maxTotalBytes: 128 * 1024 * 1024 });
  const tick = budget();
  const shared = [...elements(files.get("xl/sharedStrings.xml")?.toString("utf8") ?? "", "si", tick)]
    .map(item => runs(item.inner, tick));
  const path = sheetPath(files, tick);
  const sheet = path && files.get(path)?.toString("utf8");
  if (!sheet) throw invalid("В файле нет листа с операциями.");
  const rows: Cell[][] = [];
  for (const row of elements(sheet, "row", tick)) {
    const cells: Cell[] = [];
    for (const { attributes, inner } of elements(row.inner, "c", tick)) {
      const column = columnIndex(attribute(attributes, "r") ?? "");
      if (column < 0) continue;
      const type = attribute(attributes, "t");
      const value = elements(inner, "v", tick).next().value?.inner;
      if (type === "s") cells[column] = { text: shared[Number(value)] ?? "" };
      else if (type === "inlineStr") cells[column] = { text: runs(inner, tick) };
      else if (type === "str" || type === "e") cells[column] = { text: decode(value ?? "") };
      else if (value !== undefined) cells[column] = { number: value.trim() };
    }
    rows.push(cells);
  }
  return rows;
}

/** Python's str.strip(): its whitespace includes \x1c–\x1f and \x85 but not U+FEFF. */
const strip = (text: string) =>
  text.replace(/^[\t\n\v\f\r \x1c-\x1f\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t\n\v\f\r \x1c-\x1f\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g, "");

const textOf = (cell: Cell | undefined) => cell === undefined ? "" : "text" in cell ? cell.text : cell.number;

/** Decimal digits rounded half to even, like Python's format(Decimal(x), '.2f'). */
function roundDecimal(sign: string, whole: string, fraction: string) {
  const kept = BigInt((whole || "0") + fraction.slice(0, 2).padEnd(2, "0"));
  const rest = fraction.slice(2);
  const up = rest && (rest[0] > "5" || (rest[0] === "5" && (/[1-9]/.test(rest.slice(1)) || kept % 2n === 1n)));
  const value = kept + (up ? 1n : 0n);
  const digits = value.toString().padStart(3, "0");
  const text = `${digits.slice(0, -2)}.${digits.slice(-2)}`;
  return value === 0n || sign !== "-" ? text : `-${text}`;
}

/** The amount as the earlier script printed it: a number cell went through a float, a text cell through Decimal. */
function money(cell: Cell | undefined, line: number) {
  if (cell === undefined) throw invalid(`Нет суммы в строке ${line}.`);
  if ("number" in cell) {
    const value = Number(cell.number);
    if (!Number.isFinite(value)) throw invalid(`Некорректная сумма в строке ${line}.`);
    // A binary double is a tie at two decimals only for fractions of 1/8; Python then rounds half to even.
    const exact = /^(-?)(\d+)\.(\d+)$/.exec(value.toFixed(3));
    if (exact && Number.isInteger(value * 8) && exact[3].endsWith("5")) return roundDecimal(exact[1], exact[2], exact[3]);
    const fixed = value.toFixed(2);
    return fixed === "-0.00" ? "0.00" : fixed;
  }
  const match = /^([+-]?)(\d*)(?:[.,](\d*))?$/.exec(cell.text.trim());
  if (!match || !(match[2] || match[3])) throw invalid(`Некорректная сумма в строке ${line}.`);
  return roundDecimal(match[1], match[2], match[3] ?? "");
}

function day(cell: Cell | undefined, line: number) {
  if (cell && "number" in cell) {
    const serial = Number(cell.number);
    if (Number.isInteger(serial) && serial > 0 && serial < 100_000) {
      return new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000).toISOString().slice(0, 10);
    }
  }
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(textOf(cell).trim());
  const iso = match && `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}`;
  if (!iso || new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) !== iso) throw invalid(`Некорректная дата в строке ${line}.`);
  return iso;
}

const minorOf = (amount: string) => BigInt(amount.replace(".", "")).toString();
const pythonJson = (values: readonly string[]) => `[${values.map(value => JSON.stringify(value)).join(", ")}]`;

export function parseBbvaWorkbook(account: string, bytes: Uint8Array): AccountStatement {
  const rows = workbookRows(bytes);
  const start = rows.findIndex(row => titles.every((title, index) => textOf(row[index + 1]).trim() === title));
  if (start < 0) throw invalid("Это не выписка BBVA: не найдена строка заголовков «F.Valor, Fecha, Concepto…».");
  const operations: (BankOperation & { balance: string })[] = [];
  const seen = new Set<string>();
  rows.slice(start + 1).forEach((row, index) => {
    const line = start + index + 2;
    if (row.slice(1, 10).every(cell => !textOf(cell).trim())) return;
    const posted = day(row[2], line);
    const valueDate = day(row[1], line);
    const amount = money(row[5], line);
    const currency = textOf(row[6]).trim();
    const balance = money(row[7], line);
    if (!/^[A-Z]{3}$/.test(currency)) throw invalid(`Некорректная валюта в строке ${line}.`);
    const parts = [row[3], row[4], row[9]].map(cell => strip(textOf(cell))).filter(Boolean);
    const description = [...new Set(parts)].join(" · ");
    const digest = createHash("sha256").update(pythonJson([posted, valueDate, amount, textOf(row[6]), balance, description]))
      .digest("hex").slice(0, 32);
    const id = `bbva-${digest}`;
    if (seen.has(id)) throw invalid(`Строка ${line} повторяет предыдущую операцию.`);
    seen.add(id);
    if (minorOf(amount) === "0") return;
    operations.push({ account, id, date: posted, minor: minorOf(amount), currency,
      description: maskCards(description).slice(0, 4096), balance: minorOf(balance) });
  });
  if (!operations.length) throw invalid("В выписке BBVA нет операций.");
  // «Últimos movimientos» lists the newest first; the period export may list the oldest first.
  // Rows of one day keep the bank's order: the export lists the newest first.
  const newestFirst = operations[0].date >= operations[operations.length - 1].date;
  const latest = newestFirst ? operations[0] : operations[operations.length - 1];
  return {
    operations: operations.map(({ balance: _, ...operation }) => operation),
    balances: [{ currency: latest.currency, product: "", on: latest.date, minor: latest.balance }],
  };
}
