// Tax audit № 6 (LIRPF art. 14.1.b, RIRPF art. 7.2): the year's criterion of imputation — devengo, cobros y pagos or not set.
import assert from "node:assert/strict";
import { test } from "node:test";
import { yearTaxTarget, type CashOperation } from "../../src/core/cashflow/tax.ts";

const receipt: CashOperation = { account: "biz", id: "pay-1", date: "2027-01-15", minor: "121000", currency: "EUR", description: "Transferencia Cliente Síntesis",
  accountTitle: "BBVA", region: "ES", sphere: "business", category: null, source: "owner", invoice: { id: "inv-12" }, expense: null, subscription: null };
const regime = { method: "simplified" as const, activity: "professional" as const, startsOn: "2026-01-01", source: "Синтетика", confirmed: true };
// The December service: 900 € plus a 100 € surcharge, IVA 210 €, invoiced 20.12.2026, paid 15.01.2027.
const accrual = [{ id: "inv-12", date: "2026-12-20", minor: "100000", description: "Счёт № 12 · Cliente Síntesis" }];
const target = (criteria: ReadonlyMap<number, "accrual" | "cash">) => yearTaxTarget({ today: "2027-01-20", operations: [receipt],
  subscriptions: new Map(), archivePayments: [], regime, incomeRecognition: { criteria, accrual } });

test("начисление (devengo): доход 1 000 € относится к 2026 по дате счёта, а не к дню оплаты", () => {
  const view = target(new Map([[2026, "accrual"]]));
  assert.deepEqual([view.year, view.incomeMinor], [2026, "100000"]);
  assert.ok(view.notes.some(note => /Критерий 2026: начисление \(devengo, ст\. 14\.1\.b LIRPF\)/u.test(note)));
});

test("не задано: прежний расчёт по дате оплаты (2026 — 0 €) и заметное предупреждение с примером", () => {
  const view = target(new Map());
  assert.equal(view.incomeMinor, "0");
  assert.ok(view.notes.some(note => /Критерий признания доходов 2026 не задан/u.test(note) && /счёт декабря, оплаченный в январе/u.test(note)));
});

test("кассовый критерий: по дате оплаты, со сроком выбора и пометкой про расходы", () => {
  const view = target(new Map([[2026, "cash"]]));
  assert.equal(view.incomeMinor, "0");
  assert.ok(view.notes.some(note => /ст\. 7\.2 RIRPF.*не меньше трёх лет/u.test(note)));
});
