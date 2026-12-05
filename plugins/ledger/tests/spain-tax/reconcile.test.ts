import assert from "node:assert/strict";
import { test } from "node:test";
import { vatQuarter, type VatDebit } from "../../src/core/spain-tax/quarter.ts";
import { reconcileYear } from "../../src/core/spain-tax/reconcile.ts";

const q3 = vatQuarter({ year: 2026, quarter: 3, sales: [], invoices: new Map(), filed: [],
  expenses: [{ projectId: "p", expenseId: "e1", supplier: "Papelería Síntesis", basis: "Ticket", vat: null, date: "2026-09-10", currency: "EUR",
    minor: "12100", category: "other", debit: null }],
  decisions: new Map([["synthcloud", { key: "synthcloud", place: "non_eu" as const, country: "US", vatNumber: null }]]),
  debits: [
    { account: "a", id: "s1", date: "2026-08-05", minor: "-20000", currency: "EUR", description: "SYNTHCLOUD INC", reason: "subscription" },
  ] satisfies VatDebit[] });

// Ledger's estimate is 42,00: the supplier's debit has no invoice, so the deduction is not claimed (art. 97 LIVA).
test("сверка 3T: 303 подано −14,11, оценка Ledger 42,00 — разница 56,11 и причины; 130 подано 2 817,85 против 2 872,21", () => {
  const view = reconcileYear({ year: 2026, quarters: [3], vat: [q3],
    irpf: [{ quarter: 3, estimateMinor: "287221" }],
    filed: [
      { model: "303", quarter: 3, payments: [], result: { resultMinor: "-1411", pendingMinor: "0" }, declarationId: "dec-303" },
      { model: "130", quarter: 3, payments: ["281785"], result: null },
    ] });
  assert.deepEqual(view.rows.map(row => [row.quarter, row.model, row.ledgerMinor, row.filedMinor, row.differenceMinor, row.filedSource]), [
    [3, "303", "4200", "-1411", "5611", "Результат поданной декларации (casilla 71), внесён владельцем"],
    [3, "130", "287221", "281785", "5436", "Платежи декларации в архиве AEAT"],
  ]);
  assert.deepEqual(view.rows[0].reasons, [
    "Режим IVA счёта не подтверждён: 1 — считается по подсказке.",
    "Без счёта, по классификации поставщика: 1 — IVA поставщика по счёту может отличаться.",
    "Испанские расходы без выделенного IVA: 1 на 121,00 € — если фактура с IVA есть, внесите базу и IVA.",
    "Курс: база самоначисления — сумма списания в EUR по курсу банка, в декларации мог быть курс счёта.",
    "Перенос неизвестен: результат поданной 303 за II квартал 2026 не внесён.",
  ]);
  assert.deepEqual(view.rows[1].reasons, [
    "Оценка 130 не учитывает вычеты среза B: амортизацию, Amazon Business, расходы без связи с операцией.",
    "Доход в оценке — по дате поступления оплаты, в декларации — по дате счёта.",
  ]);
  assert.equal(view.review, "needs_review");
  assert.deepEqual(view.rows.map(row => row.declarationId), ["dec-303", null]);
});

test("сверка: декларации нет — «не подана»; 303 без результата и платежа — разница неизвестна; 130 negativa — 0", () => {
  const view = reconcileYear({ year: 2026, quarters: [2, 3], vat: [{ ...q3, quarter: 2 }, q3],
    irpf: [{ quarter: 2, estimateMinor: "0" }, { quarter: 3, estimateMinor: null }],
    filed: [{ model: "303", quarter: 2, payments: ["0"], result: null }, { model: "130", quarter: 2, payments: ["0"], result: null }] });
  assert.deepEqual(view.rows.map(row => [row.quarter, row.model, row.filedMinor, row.differenceMinor, row.filedSource]), [
    [2, "303", null, null, "Декларация в архиве, результат не внесён: внесите casilla 71"],
    [2, "130", "0", "0", "Платежи декларации в архиве AEAT"],
    [3, "303", null, null, "Не подана: в архиве AEAT нет декларации"],
    [3, "130", null, null, "Не подана: в архиве AEAT нет декларации"],
  ]);
  assert.deepEqual(view.rows[1].reasons, []);
});
