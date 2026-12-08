// Form 2 of the printed invoice (core/invoices/print-form.ts) laid out on A4 in grey: the dark band, the head (the issuer,
// the QR block when there is one, the title and the number), the plate with the total, the recipient and the dates on the
// first page; the table of lines (its header again on every page it runs over, a row never split); the mentions and the
// totals; the bank details in a frame, the note and the signature at the end; at each foot the issuer and the page.
// Inter 4.1 Regular and SemiBold (inter-fonts.ts), embedded as subsets; the earlier forms stay on DejaVu Sans.
import { formText, type InvoiceForm } from "../../../core/invoices/print-form.ts";
import { interRegular, interSemiBold, requireInter } from "./inter-fonts.ts";
import { emitPdf, margin, page, textWidth, wrap as wrapIn, type Op } from "./layout-pdf.ts";

const width = page.width - margin.left - margin.right;
const left = margin.left;
const right = page.width - margin.right;
const ink = { text: 0.08, muted: 0.42, rule: 0.78, plate: 0.945, band: 0.12, frame: 0.82 };
/** 1 mm in points. */
export const mm = 72 / 25.4;
/** The QR code's side: 32 mm (Orden HAC/1177/2024 art. 21: 30–40 mm), as the mockup. */
export const qrSide = 32 * mm;
const label = 7;
const body = 9.5;

type Text = { size?: number; gray?: number; bold?: boolean; spacing?: number };
const faceOf = (style: Text = {}) => style.bold ? interSemiBold() : interRegular();
/** Lines no wider than `width` in Inter (SemiBold when `bold`). */
const wrap = (text: string, size: number, width: number, bold = false) => wrapIn(text, size, width, bold ? interSemiBold() : interRegular());

class Pages {
  pages: Op[][] = [[]];
  y = page.height - margin.top;
  private repeat: (() => void) | null = null;
  get ops() { return this.pages[this.pages.length - 1]; }
  text(x: number, y: number, text: string, style: Text = {}) {
    if (!text) return;
    this.ops.push({ kind: "text", x, y, size: style.size ?? body, gray: style.gray ?? ink.text, text,
      ...style.bold ? { face: 1 } : {}, ...style.spacing ? { spacing: style.spacing } : {} });
  }
  width(text: string, style: Text = {}) {
    return textWidth(text, style.size ?? body, faceOf(style)) + (style.spacing ?? 0) * [...text].length;
  }
  right(x: number, y: number, text: string, style: Text = {}) { this.text(x - this.width(text, style), y, text, style); }
  /** A bilingual label «English / Español»: the English in the main tone, the Spanish muted (the mockup); one language —
   * the main tone, as the first part of a pair. */
  pair(x: number, y: number, text: string, style: Text = {}) {
    const at = text.indexOf(" / ");
    if (at < 0) return this.text(x, y, text, style);
    const english = text.slice(0, at);
    this.text(x, y, english, style);
    this.text(x + this.width(english, style), y, text.slice(at), { ...style, bold: false, gray: ink.muted });
  }
  rule(y: number, gray = ink.rule, lineWidth = 0.6, x1 = left, x2 = right) { this.ops.push({ kind: "rule", x1, y1: y, x2, y2: y, gray, width: lineWidth }); }
  fill(x: number, y: number, w: number, h: number, gray: number) { this.ops.push({ kind: "fill", x, y, w, h, gray }); }
  box(x: number, y: number, w: number, h: number) { this.ops.push({ kind: "box", x, y, w, h, gray: ink.frame, width: 0.7 }); }
  need(height: number) {
    if (this.y - height >= margin.bottom) return;
    this.pages.push([]);
    this.y = page.height - margin.top;
    this.repeat?.();
  }
  repeating(draw: (() => void) | null) { this.repeat = draw; }
}

/** A small label in capitals with spacing, as the mockup's. */
const caps = { size: label, gray: ink.muted, spacing: 0.7 };
const upper = (text: string) => text.toLocaleUpperCase("es");

/** The QR block at the top centre of the head: «QR tributario:», the code, «VERI*FACTU»; its height. */
function qr(pages: Pages, form: InvoiceForm, top: number) {
  if (!form.qr) return 0;
  const centre = page.width / 2;
  pages.text(centre - pages.width("QR tributario:") / 2, top - body, "QR tributario:");
  // 3 mm between the captions and the code (at least 2 mm of empty field, §3 of the AEAT's QR document).
  const codeTop = top - body - 0.25 * body - 3 * mm;
  const count = form.qr.modules.length;
  const module = qrSide / count;
  const x0 = centre - qrSide / 2;
  form.qr.modules.forEach((row, r) => row.forEach((dark, c) => {
    if (dark) pages.fill(x0 + c * module, codeTop - (r + 1) * module, module, module, 0);
  }));
  const below = codeTop - qrSide - 3 * mm - body;
  pages.text(centre - pages.width("VERI*FACTU", { bold: true }) / 2, below, "VERI*FACTU", { bold: true });
  return top - below + 2;
}

function head(pages: Pages, form: InvoiceForm) {
  // The dark band along the top edge.
  pages.fill(0, page.height - 6, page.width, 6, ink.band);
  const top = pages.y;
  const qrHeight = qr(pages, form, top);
  // The issuer on the left (narrower when the QR stands in the middle); without it, up to the right block with 8 mm of
  // air, as the mockup (small slice 9, item 2), the right block never narrower than before.
  const numberRoom = width * 0.45;
  const rightBlock = Math.max(pages.width(upper(form.title), { size: 10, bold: true, spacing: 0.9 }), pages.width(upper(form.numberLabel), caps),
    ...wrap(form.number, 20, numberRoom, true).map(line => pages.width(line, { size: 20, bold: true })));
  const column = form.qr ? page.width / 2 - qrSide / 2 - 6 * mm - left : Math.max(width * 0.5, width - rightBlock - 8 * mm);
  let y = top - label;
  pages.text(left, y, upper(form.issuer.title), caps);
  for (const line of wrap(form.issuer.name, 13, column, true)) { y -= 17; pages.text(left, y, line, { size: 13, bold: true }); }
  y -= 4;
  for (const line of form.issuer.lines.flatMap(item => wrap(item, body, column))) { y -= 13; pages.text(left, y, line); }
  // The title, the number and its label on the right.
  let r = top - 10;
  pages.right(right, r, upper(form.title), { size: 10, bold: true, spacing: 0.9 });
  for (const line of wrap(form.number, 20, form.qr ? column : numberRoom, true)) { r -= 24; pages.right(right, r, line, { size: 20, bold: true }); }
  r -= 13;
  pages.right(right, r, upper(form.numberLabel), caps);
  pages.y = Math.min(y, r, top - qrHeight) - 16;
}

function plate(pages: Pages, form: InvoiceForm) {
  const cells = form.plate.cells;
  const start = left + width * 0.36;
  // Each cell as wide as its label or value (and the room left shared out), so that a value such as «Transferencia
  // bancaria» stays on one line; when they do not fit together, equal cells and the value wraps — every line of it, the
  // plate growing (nothing is cut).
  const room = right - 12 - start;
  const natural = cells.map(cell => Math.max(pages.width(upper(cell.label), caps), pages.width(cell.value, { size: 10 })) + 14);
  const total = natural.reduce((sum, item) => sum + item, 0);
  const widths = total <= room ? natural.map(item => item + (room - total) / cells.length) : cells.map(() => room / Math.max(cells.length, 1));
  const values = cells.map((cell, index) => wrap(cell.value, 10, widths[index]! - 8));
  const height = Math.max(54, 37 + (Math.max(1, ...values.map(item => item.length)) - 1) * 12 + 17);
  pages.need(height + 10);
  const top = pages.y;
  pages.fill(left, top - height, width, height, ink.plate);
  pages.fill(left, top - height, 3, height, ink.band);
  pages.text(left + 16, top - 16, upper(form.plate.label), caps);
  // The total on one line: the size goes down from 18 until it fits before the first cell.
  let size = 18;
  while (size > 12 && pages.width(form.plate.total, { size, bold: true }) > width * 0.36 - 24) size -= 0.5;
  pages.text(left + 16, top - 40, form.plate.total, { size, bold: true });
  let x = start;
  cells.forEach((cell, index) => {
    const step = widths[index]!;
    pages.text(x, top - 20, upper(cell.label), caps);
    values[index]!.forEach((line, n) => pages.text(x, top - 37 - n * 12, line, { size: 10 }));
    x += step;
  });
  pages.y = top - height - 16;
}

function parties(pages: Pages, form: InvoiceForm) {
  const top = pages.y;
  const column = width * 0.46;
  let y = top - label;
  pages.text(left, y, upper(form.recipient.title), caps);
  for (const line of wrap(form.recipient.name, 11.5, column, true)) { y -= 16; pages.text(left, y, line, { size: 11.5, bold: true }); }
  y -= 3;
  for (const line of form.recipient.lines.flatMap(item => wrap(item, body, column))) { y -= 13; pages.text(left, y, line); }
  const x = left + width * 0.48;
  let d = top - label;
  pages.text(x, d, upper(form.datesTitle), caps);
  d -= 6;
  for (const row of form.dates) {
    // The label on one line (the value takes the rest); a long value (a rectification's reason) wraps under it.
    const valueWidth = Math.max(70, right - x - pages.width(row.label) - 12);
    const values = wrap(row.value, body, valueWidth);
    d -= 13;
    pages.pair(x, d, row.label);
    values.forEach((line, n) => pages.right(right, d - n * 13, line));
    d -= (values.length - 1) * 13 + 3;
  }
  pages.y = Math.min(y, d) - 14;
}

/** An amount with its currency («999,999,999.99 EUR»): never broken across lines. */
const amount = (text: string) => /^-?[\d.,]+ [A-Z]{3}$/u.test(text);
/** The smallest size an amount column goes down to before… nothing else: below it the description has given its room. */
const minAmountSize = 6.5;

/**
 * The table's columns for its rows: a column too narrow for its longest amount (or a quantity's longest word) takes room from the description
 * (which keeps at least 25 % of the table), then its amounts go down in size, never below `minAmountSize`.
 */
function fitColumns(form: InvoiceForm) {
  const columns = form.table.columns.map(column => ({ ...column }));
  const sizes = columns.map(() => body);
  columns.forEach((column, index) => {
    if (index === 0) return;
    // An amount whole, with 8 pt of air before it; another cell (a quantity with its unit) by its longest word.
    const need = Math.max(0, ...form.table.rows.map(row => row.cells[index] ?? "").map(cell => amount(cell)
      ? textWidth(cell, body, interRegular()) + 8 : Math.max(...cell.split(" ").map(word => textWidth(word, body, interRegular()))) + 6));
    const short = need - column.width * width;
    if (short <= 0) return;
    const spare = Math.max(0, columns[0]!.width * width - width * 0.25);
    const taken = Math.min(spare, short);
    columns[0]!.width -= taken / width;
    column.width += taken / width;
    if (short > taken) sizes[index] = Math.max(minAmountSize, body * (column.width * width - 8) / (need - 8));
  });
  return { columns, sizes };
}

function table(pages: Pages, form: InvoiceForm) {
  const { columns, sizes } = fitColumns(form);
  const xs: number[] = [];
  let at = left;
  for (const column of columns) { xs.push(at); at += column.width * width; }
  const header = () => {
    const titles = columns.map(column => wrap(upper(column.title), 6.8, column.width * width - 6, true));
    const rows = Math.max(...titles.map(item => item.length));
    pages.need(rows * 9 + 30);
    const top = pages.y;
    titles.forEach((lines, index) => {
      const column = columns[index]!;
      lines.forEach((line, n) => {
        const y = top - 8 - (n + rows - lines.length) * 9;
        if (column.align === "end") pages.right(xs[index]! + column.width * width, y, line, { size: 6.8, bold: true, spacing: 0.3 });
        else pages.text(xs[index]!, y, line, { size: 6.8, bold: true, spacing: 0.3 });
      });
    });
    pages.y = top - rows * 9 - 6;
    pages.rule(pages.y, ink.band, 1.1);
    pages.y -= 4;
  };
  header();
  pages.repeating(header);
  for (const row of form.table.rows) {
    // A text cell wraps within its column (a description, a quantity with its unit); an amount stays whole, in its
    // column's size.
    const cells = row.cells.map((cell, index) => amount(cell) ? [cell]
      : wrap(cell, body, columns[index]!.width * width - (columns[index]!.align === "start" ? 10 : 4)));
    const lines = Math.max(...cells.map(item => item.length));
    pages.need(lines * 12.5 + 10);
    const top = pages.y;
    // Every amount of the row in one size — the smallest any of its columns needs (small slice 9, item 2).
    const amountSize = Math.min(...row.cells.flatMap((cell, index) => index > 0 && amount(cell) ? [sizes[index]!] : [body]));
    cells.forEach((rowLines, index) => rowLines.forEach((line, n) => {
      const y = top - 12 - n * 12.5;
      const style = { size: index > 0 && amount(row.cells[index] ?? "") ? amountSize : sizes[index]! };
      if (columns[index]!.align === "end") pages.right(xs[index]! + columns[index]!.width * width, y, line, style);
      else pages.text(xs[index]!, y, line, style);
    }));
    pages.y = top - lines * 12.5 - 7;
    pages.rule(pages.y, ink.rule, 0.4);
  }
  pages.repeating(null);
  pages.y -= 10;
}

function totals(pages: Pages, form: InvoiceForm) {
  const notes = form.table.notes.flatMap(note => wrap(note, 7.5, width * 0.4));
  const rows = form.totals;
  type Row = InvoiceForm["totals"][number];
  const fits = (row: Row, style: Text, from: number) => pages.width(row.label, style) + pages.width(row.value, style) + 12 <= right - from;
  // The column starts at 46 % and moves left (to 42 %; the notes take 40 %) for a label and a long amount to stand on one line.
  const need = Math.max(...rows.map(row => pages.width(row.label, row.strong ? { size: 12, bold: true } : {})
    + pages.width(row.value, row.strong ? { size: 12, bold: true } : {}) + 12));
  const x = Math.max(left + width * 0.42, Math.min(left + width * 0.46, right - need));
  // The total in 12 points, down to 10 when a long amount needs it.
  const styleOf = (row: Row): Text => {
    if (!row.strong) return {};
    let size = 12;
    while (size > 10 && !fits(row, { size, bold: true }, x)) size -= 0.5;
    return { size, bold: true };
  };
  // A bilingual label that still does not fit beside its value (a rectification's) puts its Spanish on a line of its own.
  const split = (row: Row) => row.label.includes(" / ") && !fits(row, styleOf(row), x);
  const height = Math.max(notes.length * 10, rows.reduce((sum, row) => sum + 18 + (split(row) ? 12 : 0), 16));
  pages.need(height + 6);
  const top = pages.y;
  notes.forEach((line, n) => pages.text(left, top - 9 - n * 10, line, { size: 7.5, gray: ink.muted }));
  let y = top;
  for (const row of rows) {
    if (row.strong) { y -= 8; pages.rule(y, ink.band, 0.6, x, right); y -= 18; } else y -= 16;
    const style = styleOf(row);
    const at = split(row) ? row.label.indexOf(" / ") : -1;
    if (at >= 0) pages.text(x, y, `${row.label.slice(0, at)} /`, style);
    else pages.pair(x, y, row.label, style);
    pages.right(right, y, row.value, style);
    if (at >= 0) { y -= 12; pages.text(x, y, row.label.slice(at + 3), { gray: ink.muted }); }
  }
  pages.y = Math.min(top - notes.length * 10, y) - 16;
}

function bank(pages: Pages, form: InvoiceForm) {
  if (!form.bank) return;
  // Three columns; each value wraps within its own (a long beneficiary or bank), and the frame grows with its rows.
  const columnsX = [left + 14, left + width * 0.5, left + width * 0.75];
  const ends = [columnsX[1]! - 12, columnsX[2]! - 12, right - 14];
  const laid = form.bank.cells.map((cell, index) => {
    const style: Text = cell.large ? { size: 11, bold: true, spacing: 0.2 } : { size: 10 };
    // The last cell of the frame takes the rest of its row (the bank's name across the middle and the right columns,
    // as the mockup — small slice 9, item 2).
    const last = index === form.bank!.cells.length - 1;
    const room = (last ? right - 14 : ends[index % 3]!) - columnsX[index % 3]!;
    // The IBAN is one group of letters and digits apart from its spaces: it wraps between groups when it must.
    return { cell, style, lines: wrap(cell.value, style.size!, room - (style.spacing ?? 0) * cell.value.length, style.bold) };
  });
  const rows: (typeof laid)[] = [];
  laid.forEach((item, index) => (rows[Math.floor(index / 3)] ??= []).push(item));
  const rowHeight = (row: typeof laid) => 14 + Math.max(...row.map(item => item.lines.length)) * 13 + 2;
  const height = 34 + rows.reduce((sum, row) => sum + rowHeight(row), 0) - 6;
  pages.need(height + 12);
  const top = pages.y;
  pages.box(left, top - height, width, height);
  pages.text(left + 14, top - 18, upper(form.bank.title), { ...caps, gray: ink.text, bold: true });
  let y = top - 34;
  for (const row of rows) {
    row.forEach((item, index) => {
      pages.text(columnsX[index]!, y, upper(item.cell.label), caps);
      item.lines.forEach((line, n) => pages.text(columnsX[index]!, y - 14 - n * 13, line, item.style));
    });
    y -= rowHeight(row);
  }
  pages.y = top - height - 16;
}

function closing(pages: Pages, form: InvoiceForm) {
  const noteWidth = width * 0.62;
  const lines = form.note ? form.note.lines.flatMap(line => wrap(line, 8.5, noteWidth)) : [];
  pages.need(Math.max(lines.length * 11 + 16, 70 + (wrap(form.signature.name, body, width * 0.3).length - 1) * 12));
  const top = pages.y;
  if (form.note) {
    pages.text(left, top - label, upper(form.note.title), caps);
    lines.forEach((line, n) => pages.text(left, top - 22 - n * 11, line, { size: 8.5 }));
  }
  const x = left + width * 0.7;
  pages.text(x, top - label, upper(form.signature.title), caps);
  pages.rule(top - 48, ink.band, 0.6, x, right);
  // The signer wraps within the signature's column (a company's name, «name, position»).
  const signer = wrap(form.signature.name, body, right - x);
  signer.forEach((line, n) => pages.text(x, top - 62 - n * 12, line));
  pages.y = Math.min(top - 22 - lines.length * 11, top - 70 - (signer.length - 1) * 12);
}

/** The text, or its beginning and «…», no wider than `room`. */
function shortened(text: string, size: number, room: number) {
  if (textWidth(text, size, interRegular()) <= room) return text;
  const chars = [...text];
  while (chars.length && textWidth(`${chars.join("").trimEnd()}…`, size, interRegular()) > room) chars.pop();
  return `${chars.join("").trimEnd()}…`;
}

/** The pages' operations (exported for the checks of the QR's place and of the page breaks). */
export function invoiceFormPages(form: InvoiceForm): Op[][] {
  const pages = new Pages();
  head(pages, form);
  plate(pages, form);
  parties(pages, form);
  table(pages, form);
  totals(pages, form);
  bank(pages, form);
  closing(pages, form);
  const count = pages.pages.length;
  pages.pages.forEach((ops, index) => {
    const foot = form.footer.right.replace("{page}", String(index + 1)).replace("{pages}", String(count));
    ops.push({ kind: "rule", x1: left, y1: margin.bottom - 18, x2: right, y2: margin.bottom - 18, gray: ink.rule, width: 0.4 });
    // The number and the page always whole on the right; the issuer on the left shortened with «…» when they would meet.
    const footWidth = textWidth(foot, 7.5, interRegular());
    ops.push({ kind: "text", x: left, y: margin.bottom - 30, size: 7.5, gray: ink.muted, text: shortened(form.footer.left, 7.5, width - footWidth - 18) });
    ops.push({ kind: "text", x: right - footWidth, y: margin.bottom - 30, size: 7.5, gray: ink.muted, text: foot });
  });
  return pages.pages;
}

/** Form 2 as a PDF; a character the font has not is refused by name before anything is laid out. */
export function invoiceFormPdf(form: InvoiceForm): Buffer {
  requireInter(formText(form));
  return emitPdf(invoiceFormPages(form), [{ face: interRegular(), name: "Inter-Regular" }, { face: interSemiBold(), name: "Inter-SemiBold" }]);
}
