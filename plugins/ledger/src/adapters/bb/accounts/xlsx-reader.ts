// Rows of the first worksheet of an XLSX bank statement, read with the bounded zip reader: element count and wall time
// are limited, unclosed elements refused. Shared by the BBVA and Santander readers.
import { AccountError } from "../../../core/accounts/model.ts";
import { readZip } from "./zip-reader.ts";

export type Cell = { number: string } | { text: string };
const invalid = (message: string) => new AccountError("invalid", message);

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** XML entities, then Excel's `_xHHHH_` escapes of characters XML cannot hold (as openpyxl reads them). */
export const decode = (text: string) => text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) =>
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

/** Rows of the first worksheet by row number (row 1 = 0), cells by column (A = 0). */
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
    // A row skipped by the sheet (no `<row>` element) stays an empty row, so indexes keep the sheet's row numbers.
    const number = Number(attribute(row.attributes, "r"));
    if (Number.isSafeInteger(number) && number > rows.length && number <= 1_048_576) {
      while (rows.length < number - 1) {
        tick();
        rows.push([]);
      }
    }
    rows.push(cells);
  }
  return rows;
}

export const textOf = (cell: Cell | undefined) => cell === undefined ? "" : "text" in cell ? cell.text : cell.number;
