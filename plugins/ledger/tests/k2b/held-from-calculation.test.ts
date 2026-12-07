// K2b, check 2: the part of a difference the books' reconciliation calls explained comes from the CALCULATION — for a filed
// 130 quarter, its live rows minus the rows it was filed with; for an unconfirmed IVA regime, the IVA 303 deducts by the
// hint. A book line of such a quarter or purchase is checked against the calculation's live row of its document: a defect
// of the book is a red difference naming the document, never «explained». Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { booksIrpf } from "../../src/core/books/irpf.ts";
import type { BookLine } from "../../src/core/books/model.ts";
import { booksVerdict, irpfOfYear, reconcileIrpf } from "../../src/core/books/reconcile.ts";
import { yearTotals, type TaxDeductions } from "../../src/core/cashflow/tax.ts";

const regime = { method: "normal" as const, activity: "professional" as const, startsOn: null, source: "test", confirmed: true };
const head = { number: null, counterparty: null, currency: "EUR" } as const;
const cost = (document: string, date: string, minor: string, unconfirmed = false): BookLine => ({ ...head, book: "received", document, title: "SYNTHTOOLS SL",
  operationOn: date, period: { year: 2026, quarter: 4 }, irpf: { minor, date },
  vat: unconfirmed ? { treatment: "unclassified" } as unknown as BookLine["vat"] : null });
const none = () => ({ minor: 0n, rows: [] });

function reconcile(lines: BookLine[], deductions: TaxDeductions, filed: string[], today: string) {
  const books = booksIrpf({ lines, running: [], today, criteria: new Map([[2026, "cash"]]), closedYears: new Set(), filed130: new Set(filed) });
  const totals = yearTotals({ today, operations: [], subscriptions: new Map(), archivePayments: [], archiveDeclarations: [], regime, deductions, books }, 2026);
  const differences = reconcileIrpf(irpfOfYear(lines, 2026, [], today), totals, 2026, "модель 100", null, totals.held, totals.mismatches);
  return { totals, differences, ok: booksVerdict({ guardOk: true, differences, accrualYears: [] }).ok };
}

// A purchase of 300,00 entered after the 130 of IV was filed: the calculation's live row is 300,00, the filed rows hold none.
const filedLive: TaxDeductions = { rows: [], depreciationThrough: none,
  live: [{ document: "purchase:late", date: "2026-11-20", minor: "30000", title: "SYNTHTOOLS SL", hintVatMinor: null }] };

test("K2b, проверка 2: покупка 300,00 после поданной 130 IV, книга верна (300,00) — объяснено ровно 300,00 из расчёта, «Сходятся»", () => {
  const { totals, differences, ok } = reconcile([cost("purchase:late", "2026-11-20", "30000")], filedLive, ["2026:4"], "2027-01-20");
  assert.deepEqual(totals.held, [{ reason: "filed130", year: 2026, quarter: 4, deltaMinor: "30000" }]);
  assert.deepEqual(totals.mismatches, []);
  assert.deepEqual(differences.map(row => [row.document, row.book, row.calc, row.explained]), [[null, "300,00 €", "0,00 €",
    "поданная 130 за IV квартал 2026: расходы — состав подачи, книга больше на 300,00 €"]]);
  assert.equal(ok, true);
});

test("K2b, проверка 2: та же покупка, книга (дефект) пишет 350,00 — красное «книга больше на 50,00 €» по документу, объяснены ровно 300,00", () => {
  const { totals, differences, ok } = reconcile([cost("purchase:late", "2026-11-20", "35000")], filedLive, ["2026:4"], "2027-01-20");
  assert.deepEqual(totals.held, [{ reason: "filed130", year: 2026, quarter: 4, deltaMinor: "30000" }]);
  assert.deepEqual(totals.mismatches, [{ document: "purchase:late", title: "SYNTHTOOLS SL", bookMinor: "35000", calcMinor: "30000" }]);
  assert.deepEqual(differences.map(row => [row.document, row.title, row.book, row.calc, row.explained]), [
    [null, "расходы и амортизация (модель 100)", "350,00 €", "0,00 €", null],
    [null, "расходы: объяснённая часть (модель 100)", "300,00 €", "0,00 €", "поданная 130 за IV квартал 2026: расходы — состав подачи, книга больше на 300,00 €"],
    ["purchase:late", "расход документа «SYNTHTOOLS SL» (модель 100): книга больше на 50,00 €", "350,00 €", "300,00 €", null],
  ]);
  assert.equal(ok, false);
});

// A purchase 200,00 + IVA 42,00 whose regime the owner did not confirm: 303 deducts 42,00 by the hint, the target counts
// 200,00; the book counts it whole.
const hint: TaxDeductions = {
  rows: [{ date: "2026-12-01", minor: "20000", account: "", accountTitle: "", id: "hint", description: "SYNTHTOOLS SL", reason: "expense" }],
  depreciationThrough: none, live: [{ document: "purchase:hint", date: "2026-12-01", minor: "20000", title: "SYNTHTOOLS SL", hintVatMinor: "4200" }] };

test("K2b, проверка 2: покупка 200,00 + 42,00 без режима, книга 242,00 — объяснено ровно 42,00 (IVA по подсказке расчёта), «Сходятся»", () => {
  const { totals, differences, ok } = reconcile([cost("purchase:hint", "2026-12-01", "24200", true)], hint, [], "2026-12-20");
  assert.deepEqual([totals.held, totals.mismatches], [[{ reason: "unconfirmed", deltaMinor: "4200" }], []]);
  assert.deepEqual(differences.map(row => row.explained), ["режим IVA покупки не подтверждён: расход — по подсказке расчёта (303 вычитает IVA по ней), книга больше на 42,00 €"]);
  assert.equal(ok, true);
});

test("K2b, проверка 2: та же покупка, книга (дефект) 292,00 — красное по документу «книга больше на 50,00 €», объяснены ровно 42,00", () => {
  const { totals, differences, ok } = reconcile([cost("purchase:hint", "2026-12-01", "29200", true)], hint, [], "2026-12-20");
  assert.deepEqual(totals.held, [{ reason: "unconfirmed", deltaMinor: "4200" }]);
  assert.deepEqual(totals.mismatches, [{ document: "purchase:hint", title: "SYNTHTOOLS SL", bookMinor: "29200", calcMinor: "24200" }]);
  assert.deepEqual(differences.map(row => [row.document, row.book, row.calc, row.explained === null]), [
    [null, "292,00 €", "200,00 €", true], [null, "42,00 €", "0,00 €", false], ["purchase:hint", "292,00 €", "242,00 €", true]]);
  assert.equal(ok, false);
});

test("K2b, проверка 2: живой строки расчёта по документу поданного квартала нет — книга 300,00 против 0,00, красное по документу", () => {
  const { totals, ok } = reconcile([cost("purchase:late", "2026-11-20", "30000")], { rows: [], depreciationThrough: none, live: [] }, ["2026:4"], "2027-01-20");
  assert.deepEqual([totals.held, totals.mismatches], [[], [{ document: "purchase:late", title: "SYNTHTOOLS SL", bookMinor: "30000", calcMinor: "0" }]]);
  assert.equal(ok, false);
});
