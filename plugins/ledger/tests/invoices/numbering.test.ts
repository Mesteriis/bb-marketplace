import assert from "node:assert/strict";
import { test } from "node:test";
import { formatInvoiceNumber, nextInSeries, parseInvoiceNumber, seriesCode } from "../../src/core/invoices/numbering.ts";

test("номер счёта: одна функция собирает и разбирает — счёт, исправительный, документ при счёте", () => {
  assert.equal(formatInvoiceNumber({ code: "ACME", year: 2026, n: 7 }), "ACME/2026/7");
  assert.equal(formatInvoiceNumber({ code: "ACME", year: 2026, n: 1, rectification: true }), "ACME/2026/R/1");
  assert.equal(formatInvoiceNumber({ code: "ACME", year: 2026, n: 7, document: 3 }), "ACME/2026/7/3");
  assert.deepEqual(parseInvoiceNumber("ACME/2026/7"), { code: "ACME", year: 2026, n: 7 });
  assert.deepEqual(parseInvoiceNumber("ACME/2026/R/2"), { code: "ACME", year: 2026, n: 2, rectification: true });
  assert.deepEqual(parseInvoiceNumber("ACME/2026/7/3"), { code: "ACME", year: 2026, n: 7, document: 3 });
  for (const wrong of ["acme/2026/7", "ACME/26/7", "ACME/2026/0", "ACME/2026/07", "ACME 2026 7", "ACME/2026/R/1/2", ""]) {
    assert.equal(parseInvoiceNumber(wrong), null, wrong);
  }
  // The longest one fits VERI*FACTU NumSerieFactura (Alfanumérico 60).
  assert.equal(formatInvoiceNumber({ code: "ABCDEFGHIJKL", year: 2026, n: 999999, rectification: true }), "ABCDEFGHIJKL/2026/R/999999");
});

test("код серии: заглавная латиница, цифры, дефис; 2–12 знаков; без дефиса по краям", () => {
  assert.deepEqual(["ITQ", "ACME-2", "A1", "ABCDEFGHIJKL"].map(code => seriesCode.safeParse(code).success), [true, true, true, true]);
  assert.deepEqual(["I", "itq", "-AB", "AB-", "ABCDEFGHIJKLM", "AB/C", "АБВ"].map(code => seriesCode.safeParse(code).success),
    [false, false, false, false, false, false, false]);
});

test("следующий номер: после последнего до Ledger, перенесённых и выданных; без пропусков; новый год — с 1", () => {
  assert.equal(nextInSeries({ used: [], lastBefore: 6 }), 7);
  assert.equal(nextInSeries({ used: [7], lastBefore: 6 }), 8);
  assert.equal(nextInSeries({ used: [1, 2, 3], lastBefore: null }), 4);
  assert.equal(nextInSeries({ used: [], lastBefore: null }), 1);
});
