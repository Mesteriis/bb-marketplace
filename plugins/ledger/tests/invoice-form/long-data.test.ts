// Form 2 on long data (review 1 of the form): nothing leaves the sheet's margins, nothing runs into its neighbour, nothing
// is cut off silently — long names under the signature, in the bank's frame and in the foot; an amount of 999 999 999,99
// never broken inside its digits and the totals' labels on one line; a long value of the plate printed in full; 100 lines.
// Invented data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { invoiceFormPages } from "../../src/adapters/bb/billing/invoice-form-pdf.ts";
import { interRegular, interSemiBold } from "../../src/adapters/bb/billing/inter-fonts.ts";
import { margin, page, textWidth, type Op } from "../../src/adapters/bb/billing/layout-pdf.ts";
import type { InvoiceView } from "../../src/core/invoices/model.ts";
import { invoiceDocument } from "../../src/core/invoices/print-document.ts";
import { invoiceForm, type InvoiceForm } from "../../src/core/invoices/print-form.ts";
import { mockupInvoice, mockupParties } from "./mockup.ts";

type TextOp = Extract<Op, { kind: "text" }>;
const texts = (ops: readonly Op[]) => ops.filter((op): op is TextOp => op.kind === "text");
const left = margin.left;
const right = page.width - margin.right;

/** The box a text takes: its advance across, from the descender to the cap height up. */
function box(op: TextOp) {
  const face = op.face === 1 ? interSemiBold() : interRegular();
  const w = textWidth(op.text, op.size, face) + (op.spacing ?? 0) * [...op.text].length;
  return { x0: op.x, x1: op.x + w, y0: op.y - op.size * 0.22, y1: op.y + op.size * 0.76 };
}

/** Every text within the margins and none over another, page by page; the faults named. */
function faults(pages: readonly Op[][]) {
  const found: string[] = [];
  pages.forEach((ops, number) => {
    const all = texts(ops).map(op => ({ op, ...box(op) }));
    for (const item of all) {
      if (item.x0 < left - 0.5 || item.x1 > right + 0.5) found.push(`стр. ${number + 1}: «${item.op.text}» за полем (${item.x0.toFixed(1)}–${item.x1.toFixed(1)})`);
    }
    all.forEach((a, i) => all.slice(i + 1).forEach(b => {
      const across = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const up = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      // The two parts of a bilingual label («Issue date» « / Fecha…») are one text set in two tones.
      const pair = (x: typeof a, y: typeof a) => y.op.text.startsWith(" / ") && Math.abs(y.x0 - x.x1) < 0.5;
      // Two texts on one line keep at least 2 pt between them.
      if (across > -2 && up > 0.5 && !pair(a, b) && !pair(b, a)) found.push(`стр. ${number + 1}: «${a.op.text}» на «${b.op.text}»`);
    }));
  });
  return found;
}

const base = (invoice: InvoiceView = mockupInvoice) => invoiceForm(invoiceDocument(invoice, mockupParties, "en"), "USD", undefined, { bank: "Banco Ejemplo, S.A." });
const company = "Ejemplo Soluciones Tecnológicas, S.L.";
const longName = "Ejemplo Soluciones Tecnológicas Integrales para la Transformación Digital de Empresas y Administraciones, S.L.";

test("длинные данные: подпись, банк и колонтитул переносятся или сокращаются в своих границах — без выхода за поле и наездов", () => {
  // Item 1 of the review: a company of 37 characters, then «name, position» longer.
  for (const signer of [company, `${company}, Administradora única con poderes generales de representación`]) {
    const form: InvoiceForm = { ...base(), signature: { ...base().signature, name: signer } };
    assert.deepEqual(faults(invoiceFormPages(form)), [], signer);
    // The whole name is printed (wrapped, never cut).
    const printed = texts(invoiceFormPages(form).at(-1)!).map(op => op.text).join(" ");
    assert.ok(printed.includes(signer.split(" ").slice(-3).join(" ")), printed);
  }
  // Items 2 and 3: a long beneficiary and bank; the issuer's name in the foot beside «number · Page N of M».
  const form = base();
  const long: InvoiceForm = { ...form, issuer: { ...form.issuer, name: longName },
    bank: { ...form.bank!, cells: form.bank!.cells.map(cell => cell.label === "Beneficiary" ? { ...cell, value: longName }
      : cell.label === "Beneficiary bank" ? { ...cell, value: "Banco Ejemplo de Crédito y Ahorro, Sociedad Anónima Unipersonal, Sucursal Central" } : cell) },
    signature: { ...form.signature, name: longName }, footer: { ...form.footer, left: `${longName} · NIF X0000000T` } };
  const pages = invoiceFormPages(long);
  assert.deepEqual(faults(pages), []);
  // The foot: the number and the page always whole; the issuer shortened with an ellipsis, as the review allowed.
  const foot = texts(pages[0]!).filter(op => op.y < margin.bottom - 20).map(op => op.text);
  assert.equal(foot.length, 2);
  assert.equal(foot[1], "NW/2026/1 · Page 1 of 1");
  assert.ok(foot[0]!.endsWith("…") && longName.startsWith(foot[0]!.slice(0, -1)), foot[0]);
  // The bank's frame holds its values: every text of the frame inside its box.
  const frame = pages.flat().find(op => op.kind === "box") as Extract<Op, { kind: "box" }>;
  const inside = texts(pages.flat()).filter(op => op.y < frame.y + frame.h && op.y > frame.y - 20 && op.x >= frame.x && op.x < frame.x + frame.w);
  for (const op of inside) assert.ok(op.y - op.size * 0.22 > frame.y, `«${op.text}» ниже рамки`);
  const compact = (text: string) => text.replace(/\s+/gu, "");
  assert.ok(compact(inside.map(op => op.text).join("")).includes(compact("Banco Ejemplo de Crédito y Ahorro, Sociedad Anónima Unipersonal, Sucursal Central")), "банк напечатан целиком");
  assert.ok(compact(inside.map(op => op.text).join("")).includes(compact(longName)), "получатель напечатан целиком");
});

test("сумма 999 999 999,99 не рвётся посреди цифр; подписи итогов в одну строку; длинное значение плашки — целиком", () => {
  const big = { ...mockupInvoice, currency: "EUR", totalMinor: "99999999999", baseMinor: "99999999999",
    lines: [{ ...mockupInvoice.lines[0]!, minor: "99999999999", quantity: { value: "1", unit: "servicio" }, unitPrice: "999999999.99" }] } as InvoiceView;
  const form = invoiceForm(invoiceDocument(big, mockupParties, "en"), "EUR");
  const pages = invoiceFormPages(form);
  assert.deepEqual(faults(pages), []);
  const all = texts(pages.flat()).map(op => op.text);
  // The quantity with its unit inside its column: «1 servicio» starts right of the description's column.
  const quantity = texts(pages[0]!).find(op => op.text.includes("servicio"))!;
  const description = texts(pages[0]!).filter(op => op.text.startsWith("Backend") || op.text.endsWith("charged."));
  assert.ok(quantity.x > Math.max(...description.map(op => box(op).x1)) + 2, `${quantity.text} ${quantity.x}`);
  // The amount whole wherever it stands: the price, the base, the totals, the plate.
  assert.ok(all.filter(text => text === "999,999,999.99 EUR").length >= 5, all.filter(text => text.includes("999")).join(" | "));
  assert.deepEqual(all.filter(text => /999/u.test(text) && text !== "999,999,999.99 EUR"), []);
  for (const label of ["Total taxable base", "Total VAT", "Invoice total"]) assert.ok(all.includes(label), label);
  // Item 5: a long value of the plate grows the plate, nothing is dropped.
  const reference = "Invoice NW/2026/1 — Master Service Agreement No. 2026-09/EX, Statement of Work of 31 October 2026, purchase order PO-000000-EXAMPLE";
  const long: InvoiceForm = { ...form, plate: { ...form.plate, cells: form.plate.cells.map(cell => cell.label === "Reference" ? { ...cell, value: reference } : cell) } };
  const laid = invoiceFormPages(long);
  assert.deepEqual(faults(laid), []);
  // Every character of it is printed (a long word may break at the cell's edge).
  const printed = texts(laid[0]!).map(op => op.text).join("").replace(/\s+/gu, "");
  assert.ok(printed.includes(reference.replace(/\s+/gu, "")), printed);
});

test("100 строк с длинными именами: страницы без выхода за поле и наездов", () => {
  const lines = Array.from({ length: 100 }, (_, index) => ({ ...mockupInvoice.lines[0]!, description: `Servicio ${index + 1}: ${longName}`, minor: "123456789" }));
  const many = { ...mockupInvoice, lines, totalMinor: "12345678900", baseMinor: "12345678900" } as InvoiceView;
  const form = invoiceForm(invoiceDocument(many, mockupParties, "en"), "USD");
  const pages = invoiceFormPages({ ...form, signature: { ...form.signature, name: longName }, footer: { ...form.footer, left: `${longName} · NIF X0000000T` } });
  assert.ok(pages.length > 3);
  assert.deepEqual(faults(pages), []);
});
