import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { currencyPlaces } from "../../../core/money.ts";
import { calculationTotal, type Calculation } from "../../../core/billing/calculation.ts";
import { dejaVuSansBase64 } from "./dejavu-sans.ts";
import { parseTrueType, type TrueTypeFont } from "./truetype.ts";

function money(minor: string, places: number): string {
  if (!places) return minor;
  const padded = minor.padStart(places + 1, "0");
  return `${padded.slice(0, -places)}.${padded.slice(-places)}`;
}

function literal(value: string) {
  return `(${value.replace(/[()\\]/g, "\\$&")})`;
}

// Uses PDF's standard Helvetica font. Project identifiers are the registry's
// ASCII identifiers. The full original worklogs and expense details stay in the snapshot.
export function prepareInvoicePdf(value: Calculation, version: number): Buffer {
  const direct = value.kind === "calculated_direct";
  const { currency, minor } = calculationTotal(value);
  const places = currencyPlaces(currency);
  const workCurrency = direct ? currency : "RUB";
  const lines = [
    "Invoice draft",
    `Period: ${value.month} | Calculation version: ${version}`,
    `Contract: ${direct ? value.contractId : value.contract.contractId}`,
    `Contract version: ${direct ? value.versionId : value.contract.versionId}`,
    "",
    ...value.lines.flatMap(line => [
      `Project: ${line.projectId}`, `  Services: ${workCurrency} ${money("minor" in line ? line.minor : line.rubMinor, places)}`,
      ...line.rates.map(({ rate, seconds }) => `  ${seconds} sec at ${rate.currency} ${money(rate.minor, places)}/h`),
    ]),
    "",
    ...(!direct ? [
      `Rate date: ${value.fx.date} | ${value.fx.status === "official" ? "Official" : "Manually confirmed"}`,
      `EUR quote: RUB ${value.fx.rates.EUR.value} for EUR ${value.fx.rates.EUR.nominal}`,
      `Contract surcharge: RUB ${value.contract.eurSurcharge} per EUR`,
    ] : []),
    `Services: ${currency} ${money(direct ? value.servicesMinor : value.servicesEurMinor, places)}`,
    `Compensations: ${currency} ${money(direct ? value.compensationMinor : value.compensationEurMinor, places)}`,
    `Total: ${currency} ${money(minor, places)}`,
  ];
  return textPdf(lines);
}

/** A document with characters it cannot print is refused, naming them; nothing is replaced. */
export class UnprintableError extends Error {}
function refuse(chars: Iterable<string>) {
  const named = [...new Set(chars)].map(char => `«${char}» (U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")})`);
  throw new UnprintableError(`В документе есть знаки, которые нельзя напечатать: ${named.join(", ")}.`);
}

/** Writes the objects in order with the cross-reference table; the same objects give the same bytes. */
function assemblePdf(objects: readonly (string | Buffer)[]) {
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  let offset = parts[0].length;
  const offsets = objects.map((object, index) => {
    const bytes = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`, "latin1"), typeof object === "string" ? Buffer.from(object, "latin1") : object,
      Buffer.from("\nendobj\n", "latin1")]);
    parts.push(bytes);
    const start = offset;
    offset += bytes.length;
    return start;
  });
  parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(start => `${String(start).padStart(10, "0")} 00000 n \n`).join("")}`
    + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`, "latin1"));
  return Buffer.concat(parts);
}
const stream = (dictionary: string, data: Buffer) =>
  Buffer.concat([Buffer.from(`<< ${dictionary} /Length ${data.length} >>\nstream\n`, "latin1"), data, Buffer.from("\nendstream", "latin1")]);

const size = 11;
const leading = 14;
const perPage = 47;
/** The text width of the page: A4 (595 pt) without the margins of 44 pt. */
const width = 595 - 2 * 44;
let loaded: TrueTypeFont | undefined;
const font = () => loaded ??= parseTrueType(Buffer.from(dejaVuSansBase64, "base64"));

/** The width of a line in points at the documents' size. */
export function pageTextWidth(line: string) {
  const face = font();
  return [...line].reduce((sum, char) => sum + face.advance(face.glyphOf(char.codePointAt(0)!)), 0) * size / face.unitsPerEm;
}

/** Splits a line at spaces so that no part is wider than the page; a word wider than the page is split by characters. */
function wrap(line: string) {
  if (pageTextWidth(line) <= width) return [line];
  const indent = /^ */u.exec(line)![0];
  const rows: string[] = [];
  let current = indent;
  for (const word of line.slice(indent.length).split(/ +/u)) {
    const next = current.trim() ? `${current} ${word}` : `${current}${word}`;
    if (pageTextWidth(next) <= width) {
      current = next;
      continue;
    }
    if (current.trim()) rows.push(current);
    current = `${indent}  `;
    for (const char of word) {
      if (pageTextWidth(current + char) > width && current.trim()) {
        rows.push(current);
        current = `${indent}  `;
      }
      current += char;
    }
  }
  if (current.trim()) rows.push(current);
  return rows;
}

/**
 * A text PDF of the printed forms: DejaVu Sans embedded as a subset of the glyphs used (CIDFontType2, Identity-H) with a
 * ToUnicode map, so the text copies and searches as written; lines wrapped by width, 47 to a page. A character the
 * font has not is refused by name.
 */
/** A multi-line field prints as lines: a line break starts a new one, a tab is four spaces; other controls stay. */
const asLines = (source: readonly string[]) => source.flatMap(line => line.replace(/\t/gu, "    ").split(/\r\n|\r|\n/u));

/** Refuses lines with a character the documents' font has not, naming each (as `documentPdf` would). */
export function requirePrintable(source: readonly string[]) {
  const face = font();
  const missing = asLines(source).flatMap(line => [...line].filter(char => char.codePointAt(0)! < 0x20 || char.codePointAt(0) === 0x7f
    || !face.glyphOf(char.codePointAt(0)!)));
  if (missing.length) refuse(missing);
}

export function documentPdf(source: readonly string[]): Buffer {
  const face = font();
  requirePrintable(source);
  const lines = asLines(source).flatMap(wrap);
  const unicode = new Map<number, number>();
  for (const char of lines.join("")) unicode.set(face.glyphOf(char.codePointAt(0)!), char.codePointAt(0)!);
  const glyphs = [...unicode.keys()].sort((a, b) => a - b);
  const tag = [...createHash("sha256").update(glyphs.join(",")).digest()].slice(0, 6).map(byte => String.fromCharCode(65 + byte % 26)).join("");
  const name = `/${tag}+DejaVuSans`;
  const scale = (value: number) => Math.round(value * 1000 / face.unitsPerEm);
  const program = face.subset(glyphs);
  const hex = (value: number) => value.toString(16).toUpperCase().padStart(4, "0");
  const map = [];
  for (let start = 0; start < glyphs.length; start += 100) {
    const chunk = glyphs.slice(start, start + 100);
    map.push(`${chunk.length} beginbfchar\n${chunk.map(glyph => `<${hex(glyph)}> <${hex(unicode.get(glyph)!)}>`).join("\n")}\nendbfchar`);
  }
  const cmap = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${map.join("\n")}
endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n`;
  const objects: (string | Buffer)[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    `<< /Type /Font /Subtype /Type0 /BaseFont ${name} /Encoding /Identity-H /DescendantFonts [4 0 R] /ToUnicode 7 0 R >>`,
    `<< /Type /Font /Subtype /CIDFontType2 /BaseFont ${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >>`
      + ` /FontDescriptor 5 0 R /CIDToGIDMap /Identity /DW 1000 /W [${glyphs.map(glyph => `${glyph} [${scale(face.advance(glyph))}]`).join(" ")}] >>`,
    `<< /Type /FontDescriptor /FontName ${name} /Flags 32 /FontBBox [${face.bbox.map(scale).join(" ")}] /ItalicAngle 0`
      + ` /Ascent ${scale(face.ascent)} /Descent ${scale(face.descent)} /CapHeight ${scale(face.capHeight)} /StemV 80 /FontFile2 6 0 R >>`,
    stream(`/Filter /FlateDecode /Length1 ${program.length}`, deflateSync(program, { level: 9 })),
    stream("", Buffer.from(cmap, "latin1")),
  ];
  const pages: number[] = [];
  for (let start = 0; start < Math.max(lines.length, 1); start += perPage) {
    const page = objects.length + 1;
    pages.push(page);
    const text = lines.slice(start, start + perPage).map(line =>
      `<${[...line].map(char => hex(face.glyphOf(char.codePointAt(0)!))).join("")}> Tj T*`).join("\n");
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${page + 1} 0 R >>`,
      stream("", Buffer.from(`BT /F1 ${size} Tf ${leading} TL 44 788 Td\n${text}\nET\n`, "latin1")));
  }
  objects[1] = `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map(page => `${page} 0 R`).join(" ")}] >>`;
  return assemblePdf(objects);
}

/**
 * The invoice draft's PDF on the standard Helvetica font (its bytes as they always were): lines wrapped at 76
 * characters, 47 to a page. Helvetica prints ASCII only here — a line with any other character is refused by name.
 */
export function textPdf(source: readonly string[]): Buffer {
  const other = source.flatMap(line => [...line].filter(char => char.charCodeAt(0) > 0x7e || char.charCodeAt(0) < 0x20));
  if (other.length) refuse(other);
  const lines = source.flatMap(line => line.match(/.{1,76}/g) ?? [""]);
  const font = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", font];
  const pages: number[] = [];
  for (let start = 0; start < lines.length; start += 47) {
    const page = objects.length + 1;
    pages.push(page);
    const stream = `BT /F1 11 Tf 14 TL 44 788 Td\n${lines.slice(start, start + 47).map(line => `${literal(line)} Tj T*`).join("\n")}\nET\n`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${page + 1} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`);
  }
  objects[1] = `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map(page => `${page} 0 R`).join(" ")}] >>`;
  const parts = ["%PDF-1.4\n"];
  let offset = Buffer.byteLength(parts[0]);
  const offsets = objects.map((object, index) => {
    const bytes = `${index + 1} 0 obj\n${object}\nendobj\n`;
    parts.push(bytes);
    const start = offset;
    offset += Buffer.byteLength(bytes);
    return start;
  });
  parts.push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`,
    ...offsets.map(start => `${String(start).padStart(10, "0")} 00000 n \n`),
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`);
  return Buffer.from(parts.join(""));
}
