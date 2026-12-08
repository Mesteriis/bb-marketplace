// Small slice 9, item 2: form 2 on real data — the period in words, the issuer's address on one line where the head has
// room, the bank's name across the middle and the right columns of the bank's second row, and one size for every amount
// of a table row when an amount column is narrowed. Invented data (the mockup's).
import assert from "node:assert/strict";
import { test } from "node:test";
import { invoiceFormPages } from "../../src/adapters/bb/billing/invoice-form-pdf.ts";
import type { Op } from "../../src/adapters/bb/billing/layout-pdf.ts";
import type { InvoiceView } from "../../src/core/invoices/model.ts";
import { invoiceDocument } from "../../src/core/invoices/print-document.ts";
import { invoiceForm } from "../../src/core/invoices/print-form.ts";
import { mockupInvoice, mockupParties, spanishInvoice, spanishParties } from "../invoice-form/mockup.ts";

type TextOp = Extract<Op, { kind: "text" }>;
const texts = (ops: readonly Op[]) => ops.filter((op): op is TextOp => op.kind === "text");

test("период «2026-11» печатается словами: «November 2026», «noviembre de 2026»", () => {
  const period = (language: "en" | "es") => invoiceForm(invoiceDocument(spanishInvoice, spanishParties, language), "EUR").dates
    .find(row => row.label === (language === "es" ? "Periodo" : "Period"))?.value;
  // Was: «2026-11».
  assert.deepEqual([period("en"), period("es")], ["November 2026", "noviembre de 2026"]);
});

test("шапка без QR: адрес эмитента одной строкой, пока хватает места до правого блока", () => {
  const address = "Carrer de l'Exemple Llarg, 120, 3º 2ª, 08000 Barcelona, Spain";
  const [first] = invoiceFormPages(invoiceForm(invoiceDocument(mockupInvoice, { ...mockupParties, issuer: { ...mockupParties.issuer, address } }, "en"), "USD"));
  // Was: wrapped at half the width («…3º 2ª,» / «08000 Barcelona, Spain»).
  assert.ok(texts(first!).some(op => op.text === address),
    texts(first!).filter(op => op.text.includes("Exemple") || op.text.includes("Spain")).map(op => op.text).join(" | "));
});

test("название банка — во второй строке блока, в средней и правой колонках, одной строкой", () => {
  const bank = "Banco Ejemplo, S.A. — Oficina 0001, Barcelona";
  const pages = invoiceFormPages(invoiceForm(invoiceDocument(mockupInvoice, mockupParties, "en"), "USD", undefined, { bank }));
  const all = texts(pages.flat());
  // Was: wrapped within the middle column.
  const own = all.filter(op => bank.includes(op.text) && op.text.length > 3);
  assert.deepEqual(own.map(op => op.text), [bank]);
  const label = all.find(op => op.text === "BENEFICIARY BANK")!;
  assert.equal(own[0]!.x, label.x);
});

test("уменьшенный кегль сумм: все суммы строки таблицы одним кеглем", () => {
  const big = { ...spanishInvoice, lines: [{ ...spanishInvoice.lines[0]!, minor: "99999999999", vatMinor: "21000000000" }] } as InvoiceView;
  const [first] = invoiceFormPages(invoiceForm(invoiceDocument(big, spanishParties, "es"), "EUR"));
  const vat = texts(first!).find(op => op.text === "210.000.000,00 EUR")!;
  const row = texts(first!).filter(op => op.y === vat.y && /\d EUR$/u.test(op.text));
  assert.equal(row.length, 3, row.map(op => op.text).join(" | "));
  // Was: 9,5 pt beside 7,2 pt.
  assert.equal(new Set(row.map(op => op.size)).size, 1, row.map(op => `${op.text} ${op.size}`).join(" | "));
});
