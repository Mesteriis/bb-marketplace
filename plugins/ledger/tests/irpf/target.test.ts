import assert from "node:assert/strict";
import { test } from "node:test";
import { taxTarget } from "../../src/core/cashflow/contract.ts";
import { yearTaxTarget, type CashOperation, type TaxRegime } from "../../src/core/cashflow/tax.ts";
import type { FixedAsset } from "../../src/core/irpf/assets.ts";
import { irpfDeductions, taxDeductions } from "../../src/core/irpf/deductions.ts";
import { annualEstimate } from "../../src/core/irpf/annual.ts";
import { lawRules } from "../../src/core/irpf/low-value.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { residenceFor } from "../../src/core/spain-tax/residence.ts";
import type { VatExpense } from "../../src/core/spain-tax/quarter.ts";

const regime: TaxRegime = { method: "simplified", activity: "professional", startsOn: "2026-06-02", source: "Синтетика", confirmed: false };
const op = (id: string, date: string, minor: string, extra: Partial<CashOperation> = {}): CashOperation => ({ account: "acc", id, date, minor,
  currency: "EUR", description: `Synthetic ${id}`, accountTitle: "BBVA · autónomo", region: "ES", sphere: "business", category: null, source: "owner",
  invoice: null, expense: null, subscription: null, ...extra });
// Income 10 000 € in August, 3 000 € in November; a 121 € invoice (Spanish IVA 21) paid in September.
const operations = [
  op("in1", "2026-08-10", "1000000", { invoice: { id: "i1" } }), op("in2", "2026-11-10", "300000", { invoice: { id: "i2" } }),
  op("pay", "2026-09-01", "-12100", { expense: { projectId: "p", expenseId: "e1" } }),
];
const invoice: VatExpense = { projectId: "p", expenseId: "e1", supplier: "Synthetic Supplier", basis: "Factura", date: "2026-09-01", currency: "EUR",
  minor: "12100", category: "other", vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" }, debit: { account: "acc", id: "pay", minor: "12100", currency: "EUR" } };
const laptop: FixedAsset = { id: "lap", title: "Ноутбук", group: "information", inServiceOn: "2026-07-01", costMinor: "150000", isNew: true,
  source: null, review: "needs_review" };
const archive = {
  archivePayments: [{ id: "pay-3t", model: "130", year: 2026, declarationId: "dec-3t", quarter: 3, paidOn: "2026-10-20", minor: "150000", bank: null }],
  archiveDeclarations: [{ id: "dec-3t", model: "130", year: 2026, quarter: 3 }],
};
const deductions = taxDeductions([irpfDeductions({ year: 2026, expenses: [invoice], debits: [], outside: [], decisions: new Map(), invoices: new Map(),
  assets: [laptop], activityFrom: regime.startsOn })], [laptop], () => "BBVA · autónomo");

test("налоговая цель: поданный III квартал не меняется от новых вычетов; IV квартал считается с ними", () => {
  const before = yearTaxTarget({ today: "2026-12-04", operations, subscriptions: new Map(), ...archive, regime });
  const after = yearTaxTarget({ today: "2026-12-04", operations, subscriptions: new Map(), ...archive, regime, deductions });
  const q3 = (target: typeof before) => target.quarters[2];
  assert.deepEqual([q3(before).filedMinor, q3(before).accruedMinor], ["150000", "150000"]);
  assert.deepEqual([q3(after).filedMinor, q3(after).accruedMinor, q3(after).paidMinor, q3(after).state], ["150000", "150000", "150000", "paid"]);
  // Old: expenses 121,00 (the debit, IVA included). New: 100,00 (the base) and depreciation to today.
  assert.equal(before.expensesMinor, "12100");
  // Depreciation through 04.12.2026: 1 500 × 26 % × 157/365 = 167,75.
  assert.equal(after.expensesMinor, "26775");
  assert.deepEqual(after.sources.expenses.rows.map(row => [row.id, row.minor, row.reason]), [["e1", "10000", "expense"], ["lap", "16775", "asset"]]);
  // IV quarter: cumulative 13 000 − 267,75 = 12 732,25; less 10 % (1 273,23 ≤ 3 000) = 11 459,02; 20 % = 2 291,80; less 1 500 → 791,80.
  assert.equal(after.quarters[3].estimateMinor, "79180");
  assert.equal(taxTarget.safeParse(after).success, true);
});

test("налоговая цель 2027: без ставки владельца — «нет данных» с объяснением; со ставкой 19 % — считается", () => {
  const next = [op("in27", "2027-03-10", "1000000", { invoice: { id: "i27" } })];
  const plain = yearTaxTarget({ today: "2027-04-02", operations: next, subscriptions: new Map(), archivePayments: [], regime: { ...regime, startsOn: "2026-06-02" } });
  assert.equal(plain.status, "needs_data");
  assert.match(plain.notes.join(" "), /Ставка аванса 2027 — 19 или 20 %.*укажите её в «IRPF» → «Решения года»/u);
  const rated = yearTaxTarget({ today: "2027-04-02", operations: next, subscriptions: new Map(), archivePayments: [], regime,
    advanceRates: new Map([[2027, 19 as const]]) });
  // 10 000 − 5 % (500) = 9 500 × 19 % = 1 805,00.
  assert.deepEqual([rated.status, rated.quarters[0].estimateMinor], ["estimated", "180500"]);
});

test("цель 130 (и значит 100): компенсация, полученная вне счёта, — нетто 0; без отметки — расход полностью", () => {
  const ops = [op("in", "2026-08-10", "1000000", { invoice: { id: "i" } }), op("pay", "2026-09-05", "-4000", { expense: { projectId: "p", expenseId: "t1" } })];
  const tool: VatExpense = { projectId: "p", expenseId: "t1", supplier: "SYNTHTOOLS LTD", basis: "Licencia", date: "2026-09-05", currency: "EUR",
    minor: "4000", category: "other", vat: null, debit: { account: "acc", id: "pay", minor: "4000", currency: "EUR" } };
  const target = (marks: Map<string, never>) => yearTaxTarget({ today: "2026-12-04", operations: ops, subscriptions: new Map(), archivePayments: [], regime,
    deductions: taxDeductions([irpfDeductions({ year: 2026, expenses: [tool], debits: [], outside: [], decisions: new Map(), invoices: new Map(),
      assets: [], activityFrom: regime.startsOn, compensations: marks })], [], () => "x", regime.startsOn) });
  const settled = new Map([["p\u0000t1", { state: "settled", clientId: "c", settledOn: "2026-09-20", automatic: false } as never]]);
  assert.deepEqual([target(settled).incomeMinor, target(settled).expensesMinor], ["1000000", "0"]);
  assert.equal(target(new Map<string, never>()).expensesMinor, "4000");
});

test("конфликт версий порога делает неполными и цель 130, и модель 100 — та же строка, что в вычетах", () => {
  const conflictRule = (id: string) => ({ id, scope: "date" as const, from: "2026-01-01", until: null, appliedFrom: null, unitLimitMinor: "60000",
    annualCapMinor: "2500000", source: id, setBy: "owner" as const, priority: 3, priorityBasis: id, sphere: { groups: null, condition: "new" as const } });
  const rules = [...lawRules, conflictRule("a"), conflictRule("b")];
  const pc: FixedAsset = { ...laptop, id: "pc", costMinor: "45000", inServiceOn: "2026-07-01" };
  const view = irpfDeductions({ year: 2026, expenses: [], debits: [], outside: [], decisions: new Map(), invoices: new Map(), assets: [pc],
    activityFrom: regime.startsOn, rules });
  const line = "Конфликт версий порога escaso valor: 1 — укажите приоритет и основание; расчёт неполный.";
  assert.ok(view.issues.includes(line));
  const model = taxDeductions([view], [pc], () => "x", regime.startsOn, rules);
  const target = yearTaxTarget({ today: "2026-12-04", operations, subscriptions: new Map(), archivePayments: [], regime, deductions: model });
  assert.ok(target.notes.includes(line));
  const annual = annualEstimate({ year: 2026, residence: residenceFor([], 2026), settings: defaultSettings(2026), method: "simplified",
    incomeMinor: "0", expensesMinor: "0", quarters: [], issues: model.issuesFor(2026) });
  assert.ok(annual.notes.includes(line));
});
