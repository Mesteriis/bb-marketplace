// Form 2's layout: the QR block (Orden HAC/1177/2024 arts. 20–21, AEAT «Características del QR» v0.5.0 §3) — 32 mm, within
// 30–40 mm; at least 2 mm of empty field around it; «QR tributario:» above and «VERI*FACTU» below in a size not smaller than
// the invoice's data; the first thing on the invoice and only on the first page. Pages: the head and the plate on the first,
// the table's header again on every page it runs over, a row never split, the bank, the note and the signature at the end,
// the foot on each page — for 1, 12 and 100 lines. Invented data (the mockup's).
import assert from "node:assert/strict";
import { test } from "node:test";
import { invoiceFormPages, mm, qrSide } from "../../src/adapters/bb/billing/invoice-form-pdf.ts";
import { textWidth, type Op } from "../../src/adapters/bb/billing/layout-pdf.ts";
import type { InvoiceView } from "../../src/core/invoices/model.ts";
import { invoiceDocument } from "../../src/core/invoices/print-document.ts";
import { invoiceForm } from "../../src/core/invoices/print-form.ts";
import { fixtureQr, mockupInvoice, mockupParties } from "./mockup.ts";

type TextOp = Extract<Op, { kind: "text" }>;
const texts = (ops: readonly Op[]) => ops.filter((op): op is TextOp => op.kind === "text");
const form = (invoice: InvoiceView, qr = false) => invoiceForm(invoiceDocument(invoice, mockupParties, "en"), "USD",
  qr ? { modules: fixtureQr, verifiable: true } : undefined);

test("QR VERI*FACTU: 32 мм (в пределах 30–40), поле не меньше 2 мм, подписи не мельче данных, первым и только на первой странице", () => {
  assert.equal(Math.round(qrSide * 100) / 100, 90.71);
  const [first] = invoiceFormPages(form(mockupInvoice, true));
  const modules = first!.filter(op => op.kind === "fill" && op.gray === 0) as Extract<Op, { kind: "fill" }>[];
  const x0 = Math.min(...modules.map(op => op.x));
  const x1 = Math.max(...modules.map(op => op.x + op.w));
  const y0 = Math.min(...modules.map(op => op.y));
  const y1 = Math.max(...modules.map(op => op.y + op.h));
  // The fixture's corners are dark: the dark modules span the whole code.
  assert.equal(Math.round((x1 - x0) / mm * 100) / 100, 32);
  assert.equal(Math.round((y1 - y0) / mm * 100) / 100, 32);
  assert.ok(x1 - x0 >= 30 * mm && x1 - x0 <= 40 * mm);
  // Every other text keeps 2 mm off the code (its box: baseline − 0.25 size to baseline + size).
  const all = texts(first!);
  for (const op of all) {
    const box = { left: op.x, right: op.x + textWidth(op.text, op.size) + (op.spacing ?? 0) * [...op.text].length, bottom: op.y - op.size * 0.25, top: op.y + op.size };
    const apart = box.right <= x0 - 2 * mm || box.left >= x1 + 2 * mm || box.top <= y0 - 2 * mm || box.bottom >= y1 + 2 * mm;
    assert.ok(apart, `«${op.text}» ближе 2 мм к коду`);
  }
  const above = all.find(op => op.text === "QR tributario:")!;
  const below = all.find(op => op.text === "VERI*FACTU")!;
  assert.ok(above.y > y1 && below.y < y0, "подписи над и под кодом");
  const data = all.find(op => op.text === "NORTHWIND DEVICES LLC")!;
  const body = all.find(op => op.text === "08/12/2026")!;
  assert.ok(above.size >= body.size && below.size >= body.size, `подписи ${above.size}/${below.size}, данные ${body.size}`);
  assert.ok(data);
  // The first thing on the invoice: the first text drawn is the code's own.
  assert.equal(all[0]!.text, "QR tributario:");
  // Without the block the head has no code.
  const [plain] = invoiceFormPages(form(mockupInvoice));
  assert.equal(texts(plain!).some(op => op.text === "QR tributario:" || op.text === "VERI*FACTU"), false);
  assert.equal(plain!.some(op => op.kind === "fill" && op.gray === 0), false);
});

const withLines = (count: number) => ({ ...mockupInvoice, totalMinor: String(360000 * count), baseMinor: String(360000 * count),
  lines: Array.from({ length: count }, (_, index) => ({ ...mockupInvoice.lines[0]!,
    description: `Line ${index + 1}: backend development and integration services, deliverables of Section 6 of the SOW, part ${index + 1} end` })) }) as InvoiceView;

for (const count of [1, 12, 100]) {
  test(`${count} строк: шапка и плашка на первой, заголовок таблицы на каждой её странице, строка не рвётся, банк и подпись в конце, колонтитул везде`, () => {
    const pages = invoiceFormPages(form(withLines(count), true));
    const n = pages.length;
    pages.forEach((ops, index) => {
      const all = texts(ops).map(op => op.text);
      assert.ok(all.includes(`NW/2026/1 · Page ${index + 1} of ${n}`), `колонтитул страницы ${index + 1}`);
      assert.ok(all.includes("IVAN EJEMPLO SOLER · NIF X0000000T"));
      assert.equal(all.includes("INVOICE / FACTURA"), index === 0);
      assert.equal(all.includes("INVOICE TOTAL / TOTAL FACTURA"), index === 0);
      assert.equal(all.includes("QR tributario:"), index === 0);
      assert.equal(ops.some(op => op.kind === "fill" && op.gray === 0), index === 0, "QR только на первой");
    });
    // Every line's description starts and ends on one page.
    for (let line = 1; line <= count; line++) {
      const start = pages.findIndex(ops => texts(ops).some(op => op.text.startsWith(`Line ${line}:`)));
      const end = pages.findIndex(ops => texts(ops).some(op => op.text.endsWith(`part ${line} end`) || op.text === "end" && false));
      assert.ok(start >= 0, `строка ${line}`);
      const tail = pages.findIndex(ops => texts(ops).some(op => op.text.includes(`part ${line}`)));
      assert.equal(tail, start, `строка ${line} разорвана между страницами`);
      assert.ok(end === -1 || end === start);
    }
    // The header of the table on every page that has lines.
    pages.forEach((ops, index) => {
      if (texts(ops).some(op => /^Line \d+:/u.test(op.text))) assert.ok(texts(ops).some(op => op.text === "DESCRIPTION / CONCEPTO"), `заголовок на странице ${index + 1}`);
    });
    const last = texts(pages[n - 1]!).map(op => op.text);
    for (const value of ["BANK DETAILS / DATOS BANCARIOS", "SIGNATURE / FIRMA", "NOTE / NOTA"]) {
      assert.ok(last.includes(value), value);
      assert.equal(pages.slice(0, -1).some(ops => texts(ops).some(op => op.text === value)), false, `${value} не в конце`);
    }
    if (count === 1) assert.equal(n, 1);
    if (count === 100) assert.ok(n >= 5, `страниц ${n}`);
  });
}

test("плашка и подписи испанского счёта: «Transferencia bancaria» одной строкой, подпись на одном языке — основным тоном", async () => {
  const { spanishInvoice, spanishParties } = await import("./mockup.ts");
  const [first] = invoiceFormPages(invoiceForm(invoiceDocument(spanishInvoice, spanishParties, "es"), "EUR"));
  const ops = texts(first!);
  assert.deepEqual(ops.filter(op => /Transferencia|bancaria/u.test(op.text)).map(op => op.text), ["Transferencia bancaria"]);
  assert.deepEqual(["Base imponible total", "Fecha de expedición"].map(label => ops.find(op => op.text === label)?.gray), [0.08, 0.08]);
  // A bilingual label keeps its Spanish muted.
  const english = texts(invoiceFormPages(form(mockupInvoice))[0]!);
  assert.deepEqual([english.find(op => op.text === "Issue date")?.gray, english.find(op => op.text === " / Fecha de expedición")?.gray], [0.08, 0.42]);
});
