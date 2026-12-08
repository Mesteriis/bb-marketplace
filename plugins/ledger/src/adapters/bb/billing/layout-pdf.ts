// The laid-out PDF of a printed document (core/invoices/print-document.ts) on A4: the title, the facts as label and value,
// the parties side by side, the table of lines with its header repeated on every page it runs over, totals on the right,
// the payment and notes; the page number at the foot. DejaVu Sans is embedded as a subset of the glyphs used with a
// ToUnicode map (the text copies and searches as written). A description wraps inside its column; an amount never wraps;
// a row too tall for the rest of a page continues on the next. The same document gives the same bytes.
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import type { DocumentBlock, PrintDocument, TableColumn } from "../../../core/invoices/print-document.ts";
import { documentText } from "../../../core/invoices/print-document.ts";
import { assemblePdf, font, requirePrintable, stream } from "./pdf.ts";
import type { TrueTypeFont } from "./truetype.ts";

export const page = { width: 595, height: 842 };
export const margin = { left: 44, right: 44, top: 48, bottom: 56 };
const contentWidth = page.width - margin.left - margin.right;
const ink = { text: 0, muted: 0.38, rule: 0.72, fill: 0.94 };

/** A drawing operation. `face` — the index of the embedded face (form 2: 0 Inter Regular, 1 Inter SemiBold); `spacing` —
 * extra points between characters; `box` — a stroked rectangle. The earlier forms use none of them: their bytes stay. */
export type Op = { kind: "text"; x: number; y: number; size: number; gray: number; text: string; face?: number; spacing?: number }
  | { kind: "rule"; x1: number; y1: number; x2: number; y2: number; gray: number; width: number }
  | { kind: "fill"; x: number; y: number; w: number; h: number; gray: number }
  | { kind: "box"; x: number; y: number; w: number; h: number; gray: number; width: number };

/** The width of a text at a size, in points (DejaVu Sans unless another face is named). */
export function textWidth(text: string, size: number, face: TrueTypeFont = font()) {
  return [...text].reduce((sum, char) => sum + face.advance(face.glyphOf(char.codePointAt(0)!)), 0) * size / face.unitsPerEm;
}

/** Splits a text at spaces into lines no wider than `width`; a word wider than that is split by characters. */
export function wrap(text: string, size: number, width: number, face?: TrueTypeFont): string[] {
  const rows: string[] = [];
  // A line break starts a new line, a tab is four spaces (a multi-line field, review 33).
  for (const paragraph of text.replace(/\t/gu, "    ").split(/\r\n|\r|\n/u)) {
    let current = "";
    for (const word of paragraph.split(/ +/u)) {
      const next = current ? `${current} ${word}` : word;
      if (textWidth(next, size, face) <= width) {
        current = next;
        continue;
      }
      if (current) rows.push(current);
      current = "";
      for (const char of word) {
        if (textWidth(current + char, size, face) > width && current) {
          rows.push(current);
          current = "";
        }
        current += char;
      }
    }
    rows.push(current);
  }
  return rows;
}

class Layout {
  pages: Op[][] = [[]];
  y = page.height - margin.top;
  /** What to draw again at the top of a new page (the table's header). */
  private repeat: (() => void) | null = null;
  private get ops() { return this.pages[this.pages.length - 1]; }
  text(x: number, y: number, size: number, text: string, gray = ink.text) { if (text) this.ops.push({ kind: "text", x, y, size, gray, text }); }
  right(right: number, y: number, size: number, text: string, gray = ink.text) { this.text(right - textWidth(text, size), y, size, text, gray); }
  rule(y: number, gray = ink.rule, width = 0.6, x1 = margin.left, x2 = page.width - margin.right) { this.ops.push({ kind: "rule", x1, y1: y, x2, y2: y, gray, width }); }
  fill(x: number, y: number, w: number, h: number, gray = ink.fill) { this.ops.push({ kind: "fill", x, y, w, h, gray }); }
  /** Room for `height` points on this page, or a new page (with the table's header again). */
  need(height: number) {
    if (this.y - height >= margin.bottom) return;
    this.pages.push([]);
    this.y = page.height - margin.top;
    this.repeat?.();
  }
  repeating(draw: (() => void) | null) { this.repeat = draw; }
}

function title(layout: Layout, block: Extract<DocumentBlock, { kind: "title" }>) {
  const size = 17;
  for (const line of wrap(block.text, size, contentWidth)) {
    layout.need(size + 4);
    layout.y -= size;
    layout.text(margin.left, layout.y, size, line);
    layout.y -= 4;
  }
  layout.y -= 10;
}

function facts(layout: Layout, block: Extract<DocumentBlock, { kind: "facts" }>) {
  const size = 9.5;
  const leading = 13;
  const labelWidth = 220;
  for (const row of block.rows) {
    const labels = wrap(row.label, size, labelWidth - 8);
    const values = wrap(row.value, size, contentWidth - labelWidth);
    const lines = Math.max(labels.length, values.length);
    layout.need(lines * leading);
    for (let i = 0; i < lines; i++) {
      layout.y -= leading;
      layout.text(margin.left, layout.y, size, labels[i] ?? "", ink.muted);
      layout.text(margin.left + labelWidth, layout.y, size, values[i] ?? "");
    }
  }
  layout.y -= 12;
}

function parties(layout: Layout, block: Extract<DocumentBlock, { kind: "parties" }>) {
  const gap = 20;
  const width = (contentWidth - gap * (block.parties.length - 1)) / block.parties.length;
  const size = 9.5;
  const leading = 13;
  const columns = block.parties.map(party => ({ title: wrap(party.title, 8, width), lines: party.lines.flatMap(line => wrap(line, size, width)) }));
  const height = Math.max(...columns.map(column => column.title.length * 11 + column.lines.length * leading)) + 6;
  layout.need(height);
  const top = layout.y;
  layout.rule(top);
  columns.forEach((column, index) => {
    const x = margin.left + index * (width + gap);
    let y = top - 4;
    for (const line of column.title) { y -= 11; layout.text(x, y, 8, line.toUpperCase(), ink.muted); }
    for (const line of column.lines) { y -= leading; layout.text(x, y, size, line); }
  });
  layout.y = top - height;
  layout.y -= 14;
}

function table(layout: Layout, block: Extract<DocumentBlock, { kind: "table" }>) {
  const size = 9;
  const leading = 12;
  const pad = 4;
  const widths = block.columns.map(column => column.width * contentWidth);
  const xs = widths.map((_, index) => margin.left + widths.slice(0, index).reduce((sum, width) => sum + width, 0));
  const cell = (column: TableColumn, index: number, text: string, y: number, gray = ink.text, cellSize = size) =>
    column.align === "end" ? layout.right(xs[index] + widths[index] - pad, y, cellSize, text, gray) : layout.text(xs[index] + pad, y, cellSize, text, gray);
  const headerLines = block.columns.map((column, index) => wrap(column.title, 7.5, widths[index] - 2 * pad));
  const headerHeight = Math.max(...headerLines.map(lines => lines.length)) * 10 + 2 * pad;
  const header = () => {
    const top = layout.y;
    layout.fill(margin.left, top - headerHeight, contentWidth, headerHeight);
    headerLines.forEach((lines, index) => lines.forEach((line, n) => cell(block.columns[index], index, line, top - pad - 8 - n * 10, ink.muted, 7.5)));
    layout.y = top - headerHeight;
  };
  layout.need(headerHeight + leading * 2 + 2 * pad);
  header();
  layout.repeating(header);
  for (const row of block.rows) {
    // Amounts and figures never wrap; the description wraps in its column.
    const cells = row.cells.map((text, index) => block.columns[index].align === "end" ? [text] : wrap(text, size, widths[index] - 2 * pad));
    const lines = Math.max(...cells.map(rows => rows.length));
    // A row that fits a fresh page is never split: it goes to the next page whole (with the header again).
    const height = lines * leading + 2 * pad;
    if (height <= page.height - margin.top - margin.bottom - headerHeight) layout.need(height);
    let drawn = 0;
    while (drawn < lines) {
      layout.need(leading + 2 * pad);
      const room = Math.max(1, Math.floor((layout.y - margin.bottom - 2 * pad) / leading));
      const take = Math.min(room, lines - drawn);
      const top = layout.y;
      for (let n = 0; n < take; n++) {
        cells.forEach((rows, index) => { const text = rows[drawn + n]; if (text) cell(block.columns[index], index, text, top - pad - 9 - n * leading); });
      }
      drawn += take;
      layout.y = top - take * leading - 2 * pad;
    }
    layout.rule(layout.y);
  }
  layout.repeating(null);
  // The footnotes: each tax mention once, under the table.
  if (block.notes?.length) layout.y -= 4;
  for (const note of block.notes ?? []) {
    for (const line of wrap(note, 8, contentWidth - 2 * pad)) {
      layout.need(11);
      layout.y -= 11;
      layout.text(margin.left + pad, layout.y, 8, line, ink.muted);
    }
  }
  layout.y -= 14;
}

function totals(layout: Layout, block: Extract<DocumentBlock, { kind: "totals" }>) {
  // As wide as its longest row needs (label, a gap, value), from 300 pt to the whole width.
  const needed = Math.max(...block.rows.map(row => { const size = row.strong ? 11 : 9.5; return textWidth(row.label, size) + textWidth(row.value, size) + 24; }));
  const width = Math.min(contentWidth, Math.max(300, needed));
  const left = page.width - margin.right - width;
  const right = page.width - margin.right;
  for (const row of block.rows) {
    const size = row.strong ? 11 : 9.5;
    const leading = row.strong ? 17 : 13;
    const value = textWidth(row.value, size);
    const labels = wrap(row.label, size, width - value - 12);
    layout.need(labels.length * leading + (row.strong ? 6 : 0));
    if (row.strong) {
      layout.y -= 3;
      layout.rule(layout.y, ink.text, 0.8, left, right);
    }
    labels.forEach((label, n) => {
      layout.y -= leading;
      layout.text(left, layout.y, size, label, row.strong ? ink.text : ink.muted);
      if (n === 0) layout.right(right, layout.y, size, row.value);
    });
  }
  layout.y -= 16;
}

function section(layout: Layout, block: Extract<DocumentBlock, { kind: "section" }>) {
  const size = 9.5;
  const leading = 13;
  layout.need(24 + leading);
  layout.rule(layout.y);
  layout.y -= 14;
  layout.text(margin.left, layout.y, 8, block.title.toUpperCase(), ink.muted);
  layout.y -= 2;
  const labelWidth = 220;
  for (const row of block.rows) {
    const labels = row.label ? wrap(row.label, size, labelWidth - 8) : [];
    const values = wrap(row.value, size, row.label ? contentWidth - labelWidth : contentWidth);
    const lines = Math.max(labels.length, values.length);
    layout.need(lines * leading);
    for (let i = 0; i < lines; i++) {
      layout.y -= leading;
      if (labels[i]) layout.text(margin.left, layout.y, size, labels[i], ink.muted);
      layout.text(row.label ? margin.left + labelWidth : margin.left, layout.y, size, values[i] ?? "");
    }
  }
  layout.y -= 14;
}

/** The PDF of a printed document; a character the font has not is refused by name before anything is laid out. */
export function layoutPdf(document: PrintDocument): Buffer {
  const face = font();
  requirePrintable(documentText(document));
  const layout = new Layout();
  for (const block of document.blocks) {
    if (block.kind === "title") title(layout, block);
    else if (block.kind === "facts") facts(layout, block);
    else if (block.kind === "parties") parties(layout, block);
    else if (block.kind === "table") table(layout, block);
    else if (block.kind === "totals") totals(layout, block);
    else section(layout, block);
  }
  const count = layout.pages.length;
  layout.pages.forEach((ops, index) => {
    const foot = document.footer.replace("{page}", String(index + 1)).replace("{pages}", String(count));
    ops.push({ kind: "rule", x1: margin.left, y1: margin.bottom - 18, x2: page.width - margin.right, y2: margin.bottom - 18, gray: ink.rule, width: 0.4 });
    ops.push({ kind: "text", x: page.width - margin.right - textWidth(foot, 7.5), y: margin.bottom - 30, size: 7.5, gray: ink.muted, text: foot });
  });
  return emitPdf(layout.pages);
}

/** An embedded face: the font and its name in the PDF. */
export type PdfFace = { face: TrueTypeFont; name: string };

/**
 * The PDF of laid-out pages; each face embedded as a subset of the glyphs used with its ToUnicode map. A text's `face` is
 * the index in `faces` (DejaVu Sans alone by default — the earlier forms, whose objects and bytes stay as they were).
 */
export function emitPdf(pages: readonly Op[][], faces: readonly PdfFace[] = [{ face: font(), name: "DejaVuSans" }]): Buffer {
  const hex = (value: number) => value.toString(16).toUpperCase().padStart(4, "0");
  const objects: (string | Buffer)[] = ["<< /Type /Catalog /Pages 2 0 R >>", ""];
  // Each face: Type0, CIDFont, descriptor, program, ToUnicode — objects 3–7 for the first, 8–12 for the second.
  faces.forEach(({ face, name: base }, index) => {
    const used = new Map<number, number>();
    for (const ops of pages) for (const op of ops) if (op.kind === "text" && (op.face ?? 0) === index) for (const char of op.text) used.set(face.glyphOf(char.codePointAt(0)!), char.codePointAt(0)!);
    const glyphs = [...used.keys()].sort((a, b) => a - b);
    const tag = [...createHash("sha256").update(glyphs.join(",")).digest()].slice(0, 6).map(byte => String.fromCharCode(65 + byte % 26)).join("");
    const name = `/${tag}+${base}`;
    const scale = (value: number) => Math.round(value * 1000 / face.unitsPerEm);
    const map: string[] = [];
    for (let start = 0; start < glyphs.length; start += 100) {
      const chunk = glyphs.slice(start, start + 100);
      map.push(`${chunk.length} beginbfchar\n${chunk.map(glyph => `<${hex(glyph)}> <${hex(used.get(glyph)!)}>`).join("\n")}\nendbfchar`);
    }
    const cmap = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${map.join("\n")}
endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n`;
    const program = face.subset(glyphs);
    const at = 3 + index * 5;
    objects.push(
      `<< /Type /Font /Subtype /Type0 /BaseFont ${name} /Encoding /Identity-H /DescendantFonts [${at + 1} 0 R] /ToUnicode ${at + 4} 0 R >>`,
      `<< /Type /Font /Subtype /CIDFontType2 /BaseFont ${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >>`
        + ` /FontDescriptor ${at + 2} 0 R /CIDToGIDMap /Identity /DW 1000 /W [${glyphs.map(glyph => `${glyph} [${scale(face.advance(glyph))}]`).join(" ")}] >>`,
      `<< /Type /FontDescriptor /FontName ${name} /Flags 32 /FontBBox [${face.bbox.map(scale).join(" ")}] /ItalicAngle 0`
        + ` /Ascent ${scale(face.ascent)} /Descent ${scale(face.descent)} /CapHeight ${scale(face.capHeight)} /StemV 80 /FontFile2 ${at + 3} 0 R >>`,
      stream(`/Filter /FlateDecode /Length1 ${program.length}`, deflateSync(program, { level: 9 })),
      stream("", Buffer.from(cmap, "latin1")),
    );
  });
  const resources = faces.map((_, index) => `/F${index + 1} ${3 + index * 5} 0 R`).join(" ");
  const n = (value: number) => (Math.round(value * 100) / 100).toString();
  const kids: number[] = [];
  for (const ops of pages) {
    const at = objects.length + 1;
    kids.push(at);
    const glyphsOf = (text: string, index: number) => `<${[...text].map(char => hex(faces[index]!.face.glyphOf(char.codePointAt(0)!))).join("")}>`;
    const content = ops.map(op => {
      if (op.kind === "text") {
        const index = op.face ?? 0;
        const run = `/F${index + 1} ${n(op.size)} Tf ${n(op.x)} ${n(op.y)} Td ${glyphsOf(op.text, index)} Tj`;
        // Spacing between characters (form 2's small capitals): set and reset inside the text object.
        return op.spacing ? `${n(op.gray)} g BT ${n(op.spacing)} Tc ${run} 0 Tc ET` : `${n(op.gray)} g BT ${run} ET`;
      }
      return op.kind === "rule" ? `${n(op.gray)} G ${n(op.width)} w ${n(op.x1)} ${n(op.y1)} m ${n(op.x2)} ${n(op.y2)} l S`
        : op.kind === "box" ? `${n(op.gray)} G ${n(op.width)} w ${n(op.x)} ${n(op.y)} ${n(op.w)} ${n(op.h)} re S`
          : `${n(op.gray)} g ${n(op.x)} ${n(op.y)} ${n(op.w)} ${n(op.h)} re f`;
    }).join("\n");
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width} ${page.height}] /Resources << /Font << ${resources} >> >> /Contents ${at + 1} 0 R >>`,
      stream("/Filter /FlateDecode", deflateSync(Buffer.from(content, "latin1"), { level: 9 })));
  }
  objects[1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map(kid => `${kid} 0 R`).join(" ")}] >>`;
  return assemblePdf(objects);
}
