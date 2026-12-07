// K2b, stage 1: the IRPF of a year by cash read from the record books' lines (the one derivation of K2a). Literals: income —
// the collections in EUR; costs — purchases, costs outside IVA, bank fees, a client's reimbursement (negative); depreciation —
// the closed quarters' quotas and, from today, the running estimate; a document in another currency without a rate is out
// (counted apart, never as zero); years by devengo, closed years — not covered. Synthetic lines.
import assert from "node:assert/strict";
import { test } from "node:test";
import { booksIrpf } from "../../src/core/books/irpf.ts";
import type { BookLine } from "../../src/core/books/model.ts";

const q4 = { year: 2026, quarter: 4 };
const head = { number: null, title: "Doc", counterparty: null, period: q4, currency: "EUR", vat: null } as const;
const lines: BookLine[] = [
  { ...head, book: "issued", document: "income:r1", operationOn: "2026-10-10", irpf: { minor: "640000", date: "2026-10-10" }, amountMinor: "774400" },
  { ...head, book: "issued", document: "income:r2", operationOn: "2026-11-02", currency: "USD", irpf: null, outside: "no_rate", foreign: { currency: "USD", minor: "50000" } },
  { ...head, book: "issued", document: "sale:manual:a:0", operationOn: "2026-10-01", irpf: null },
  { ...head, book: "received", document: "purchase:p1", operationOn: "2026-10-15", irpf: { minor: "20000", date: "2026-10-15" } },
  { ...head, book: "received", document: "fee:r1", operationOn: "2026-10-10", irpf: { minor: "1000", date: "2026-10-10" } },
  { ...head, book: "received", document: "cost:reta", operationOn: "2026-11-30", irpf: { minor: "29400", date: "2026-11-30" } },
  { ...head, book: "received", document: "compensation:purchase:p1", operationOn: "2026-12-01", irpf: { minor: "-5000", date: "2026-12-01" } },
  { ...head, book: "assets", document: "asset:m:2026Q3", period: { year: 2026, quarter: 3 }, operationOn: "2026-07-01", irpf: { minor: "7800", date: "2026-09-30" } },
];
const running = [{ period: q4, minor: "6123" }];

test("K2b: книги по кассе — доход 6 400,00, расходы 200,00 + 10,00 + 294,00 − 50,00, амортизация закрытого III 78,00 и оценка IV 61,23 с сегодня; USD без курса — вне книги", () => {
  const source = booksIrpf({ lines, running, today: "2026-12-06", criteria: new Map([[2026, "cash"]]), closedYears: new Set(), filed130: new Set() });
  assert.equal(source.covers(2026), true);
  assert.deepEqual(source.income.map(row => [row.id, row.date, row.minor]), [["income:r1", "2026-10-10", "640000"]]);
  assert.deepEqual(source.expenses.map(row => [row.id, row.minor, row.reason]),
    [["purchase:p1", "20000", "expense"], ["fee:r1", "1000", "bank_fee"], ["cost:reta", "29400", "business"], ["compensation:purchase:p1", "-5000", "expense"]]);
  assert.deepEqual([source.depreciationThrough("2026-09-30"), source.depreciationThrough("2026-11-30"), source.depreciationThrough("2026-12-06")], [7800n, 7800n, 13923n]);
  assert.equal(source.foreignIncome("2026-01-01", "2026-12-06"), 1);
});

test("K2b: начисление, закрытый год — книги год не покрывают (прежний расчёт); поданный 130 III — его расходы остаются поданными", () => {
  const source = booksIrpf({ lines, running, today: "2027-02-01", criteria: new Map([[2025, "cash"], [2026, "accrual"], [2027, "cash"]]),
    closedYears: new Set([2025]), filed130: new Set(["2027:1"]) });
  assert.deepEqual([source.covers(2025), source.covers(2026), source.covers(2027), source.covers(2028)], [false, false, true, true]);
  assert.deepEqual([source.frozen("2027-03-31"), source.frozen("2027-04-01")], [true, false]);
});
