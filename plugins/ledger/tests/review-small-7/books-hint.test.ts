// Small slice 7, item 1 (review of K2b stage 2, finding 1): a purchase whose IVA regime the owner has not confirmed — the
// calculation takes it by its hint (base and the IVA to deduct), the books keep the whole sum as the base with no IVA. That
// explains exactly the hint's IVA: the books' base = the calculation's base + its IVA to deduct. Any other difference (the
// reviewer's mutant: a suplido, books 99,99 €, calculation 100,00 €) is a discrepancy, red, with the document named. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BookLine } from "../../src/core/books/model.ts";
import { reconcileVat, type VatCalc } from "../../src/core/books/reconcile.ts";

const document = "purchase:_general:s-1";
const book = (base: string): BookLine => ({ book: "received", document, number: "S-1", title: "Синтетический перевозчик", counterparty: null,
  operationOn: "2026-11-03", period: { year: 2026, quarter: 4 }, currency: "EUR",
  vat: { treatment: "unclassified", baseMinor: base, rate: "0", quotaMinor: "0", deductibleMinor: "0", boxes: [] }, irpf: null } as unknown as BookLine);
const calc = (deductible: string): VatCalc => ({ period: { year: 2026, quarter: 4 }, changed: [], apart: [], amendments: [],
  rows: [{ key: document, title: "Синтетический перевозчик", hint: true, baseMinor: "10000", vatMinor: "0", deductibleMinor: deductible }] });
const hint = "режим счёта не подтверждён владельцем: расчёт берёт его по подсказке, книга IVA не считает — укажите режим в «Налогах Испании»";

test("неподтверждённый режим: книга 121,00 против 100,00 + IVA 21,00 по подсказке — объяснено; 120,99 — красное", () => {
  assert.deepEqual(reconcileVat([book("12100")], [calc("2100")]).map(row => [row.title, row.explained]), [["Синтетический перевозчик", hint]]);
  assert.deepEqual(reconcileVat([book("12099")], [calc("2100")]).map(row => [row.title, row.book, row.calc, row.explained]),
    [["Синтетический перевозчик", "база 120,99 €, IVA 0,00 €", "база 100,00 €, IVA 0,00 €, к вычету 21,00 €", null]]);
});

test("мутант проверяющего: суплидо, книга 99,99 €, расчёт 100,00 € — красное с названием документа", () => {
  // Was: explained by the hint, «Сходятся».
  assert.deepEqual(reconcileVat([book("9999")], [calc("0")]).map(row => [row.title, row.book, row.calc, row.explained]),
    [["Синтетический перевозчик", "база 99,99 €, IVA 0,00 €", "база 100,00 €, IVA 0,00 €", null]]);
});
