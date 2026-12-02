import { writeZip, type ZipEntry } from "./zip.ts";

export type Cell = string | number | null | { link: string };
export type Sheet = { name: string; rows: readonly (readonly Cell[])[] };

const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const documentRels = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageRels = "http://schemas.openxmlformats.org/package/2006/relationships";
const spreadsheetType = "application/vnd.openxmlformats-officedocument.spreadsheetml";

function xml(value: string) {
  return value
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\uD800-\uDFFF\uFFFE\uFFFF]/gu, "\uFFFD")
    .replace(/_x[\dA-F]{4}_/gi, match => "_x005F_" + match.slice(1))
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
    .replace(/\r/g, "&#13;");
}

function entry(path: string, value: string): ZipEntry {
  return { path, bytes: Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + value) };
}

function relationships(body: string) {
  return `<Relationships xmlns="${packageRels}">${body}</Relationships>`;
}

function relationship(n: number, type: string, target: string, external = false) {
  return `<Relationship Id="rId${n}" Type="${documentRels}/${type}" Target="${xml(target)}"${external ? ' TargetMode="External"' : ""}/>`;
}

function column(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + (n - 1) % 26) + name;
  }
  return name;
}

function worksheet({ rows }: Sheet, index: number): ZipEntry[] {
  if (rows.length > 1_048_576) throw new Error("Слишком много строк для XLSX.");
  const links: { ref: string; target: string }[] = [];
  const body = rows.map((row, i) => {
    const cells = row.map((cell, j) => {
      if (cell === null) return "";
      const ref = `${column(j)}${i + 1}`;
      if (typeof cell === "number") return `<c r="${ref}"><v>${cell}</v></c>`;
      const value = typeof cell === "string" ? cell : cell.link;
      if (typeof cell === "object") links.push({ ref, target: cell.link });
      if (value.length > 32767) throw new Error("Текст ячейки превышает предел XLSX.");
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
    }).join("");
    return `<row r="${i + 1}">${cells}</row>`;
  }).join("");
  const hyperlinks = links.length
    ? `<hyperlinks>${links.map(({ ref }, i) => `<hyperlink ref="${ref}" r:id="rId${i + 1}"/>`).join("")}</hyperlinks>` : "";
  const result = [entry(`xl/worksheets/sheet${index}.xml`,
    `<worksheet xmlns="${main}" xmlns:r="${documentRels}"><sheetData>${body}</sheetData>${hyperlinks}</worksheet>`)];
  if (links.length) {
    result.push(entry(`xl/worksheets/_rels/sheet${index}.xml.rels`,
      relationships(links.map(({ target }, i) => relationship(i + 1, "hyperlink", target, true)).join(""))));
  }
  return result;
}

export function writeXlsx(sheets: readonly Sheet[]): Buffer {
  const withIndex = sheets.map((sheet, i) => ({ ...sheet, index: i + 1 }));
  const types = withIndex.map(({ index }) =>
    `<Override PartName="/xl/worksheets/sheet${index}.xml" ContentType="${spreadsheetType}.worksheet+xml"/>`).join("");
  return writeZip([
    entry("[Content_Types].xml",
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${spreadsheetType}.sheet.main+xml"/>${types}</Types>`),
    entry("_rels/.rels", relationships(relationship(1, "officeDocument", "xl/workbook.xml"))),
    entry("xl/workbook.xml", `<workbook xmlns="${main}" xmlns:r="${documentRels}"><sheets>${withIndex.map(({ name, index }) =>
      `<sheet name="${xml(name)}" sheetId="${index}" r:id="rId${index}"/>`).join("")}</sheets></workbook>`),
    entry("xl/_rels/workbook.xml.rels", relationships(withIndex.map(({ index }) =>
      relationship(index, "worksheet", `worksheets/sheet${index}.xml`)).join(""))),
    ...withIndex.flatMap(sheet => worksheet(sheet, sheet.index)),
  ]);
}
