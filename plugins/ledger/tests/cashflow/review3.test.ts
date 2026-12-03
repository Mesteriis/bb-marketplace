// Review 3 of the cashflow: a declaration without its payment is not «filed 0»; several tax payments in a window are a
// probable advance too; a late payment after an overdue quarter is its probable advance.
import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveInput } from "../../src/core/tax-archive/model.ts";
import { cashflowView, type CashflowInput, type CashOperation } from "../../src/core/cashflow/view.ts";

const invoice = { archive: "a", year: 2026, number: 1 };
const simplified = { method: "simplified" as const, activity: "professional" as const, startsOn: "2026-06-02", source: "Синтетика", confirmed: true };
const normal = { method: "normal" as const, activity: "professional" as const, startsOn: null, source: "Синтетика", confirmed: false };
let serial = 0;
const op = (fields: Partial<CashOperation> & Pick<CashOperation, "date" | "minor">): CashOperation => ({
  account: "PER", id: `w${++serial}`, currency: "EUR", description: "Синтетика", accountTitle: "Банк PER", region: "ES",
  sphere: "personal", category: null, source: "default", invoice: null, expense: null, subscription: null, ...fields,
});
const tax = (date: string, minor: string) => op({ date, minor, description: "Pago de impuestos NRC 0000AAAA1111", sphere: "business", category: "taxes" });
// III quarter: Ledger's estimate 2 872,21 €; IV: cumulative 3 621,04 €.
const income = [op({ date: "2026-08-10", minor: "1511690", invoice }), op({ date: "2026-11-10", minor: "500000", invoice })];
const declarations = [{ id: "d2", model: "130", year: 2026, quarter: 2 }, { id: "d3", model: "130", year: 2026, quarter: 3 }];
const input = (over: Partial<CashflowInput>): CashflowInput => ({
  today: "2026-12-03", accounts: [], balances: [], operations: income, subscriptions: [], upcoming: [], compensations: [],
  archivePayments: [], archiveDeclarations: [], vat: null, regime: simplified, ...over,
});
const quarters = (view: ReturnType<typeof cashflowView>) => view.taxTarget.quarters.map(row => [row.quarter, row.filedMinor, row.accruedMinor, row.state]);

test("архив принимает платёж 0,00 € — так отмечается negativa", () => {
  assert.equal(archiveInput.safeParse({ kind: "payment", id: "p2", periodId: "p", documentId: "f", declarationId: "d2", paidOn: "2026-07-20",
    minor: "0", reference: "Negativa" }).success, true);
});

test("декларация 130 без платежа — не «подано 0»: квартал по оценке, строка «добавьте платёж»; платёж 0 — negativa", () => {
  const view = cashflowView(input({ archiveDeclarations: declarations,
    archivePayments: [{ id: "p2", declarationId: "d2", model: "130", year: 2026, quarter: 2, paidOn: "2026-07-20", minor: "0", bank: null }],
    operations: [...income, tax("2026-10-20", "-281785")] }));
  assert.deepEqual(quarters(view), [[1, null, "0", "before_start"], [2, "0", "0", "nothing"], [3, null, "287221", "probable"], [4, null, "74883", "accruing"]]);
  assert.ok(view.taxTarget.notes.includes("Декларация 130 за III квартал в архиве, платёж не внесён — добавьте платёж (для negativa — платёж 0,00 €)."));
  assert.equal(view.taxTarget.notes.some(note => note.startsWith("Декларация 130 за II квартал")), false);
  // Without the bank charge the III quarter stays overdue: its sum does not move into the IV.
  const unpaid = cashflowView(input({ archiveDeclarations: declarations }));
  assert.deepEqual(quarters(unpaid).slice(2), [[3, null, "287221", "overdue"], [4, null, "74883", "accruing"]]);
});

test("несколько «Pago de impuestos» в окне квартала — «вероятно уплачено», не просрочка; все кандидаты перечислены", () => {
  const view = cashflowView(input({ operations: [...income, tax("2026-10-20", "-281785"), tax("2026-10-20", "-45000")] }));
  assert.equal(view.taxTarget.quarters[2].state, "probable");
  assert.equal(view.taxTarget.paidMinor, "0");
  assert.equal(view.taxTarget.otherPaidMinor, "0");
  assert.deepEqual(view.taxTarget.sources.payments.rows.map(row => [row.kind, row.minor, row.quarter]),
    [["probable", "281785", 3], ["probable", "45000", 3]]);
  assert.ok(view.taxTarget.notes.includes("Несколько налоговых платежей в окне срока III квартала — вероятно уплачено, подтвердите: внесите декларацию в архив AEAT."));
  assert.equal(view.setAside?.overdueMinor, "0");
});

test("платёж после срока при просроченном квартале — «вероятно, просроченный аванс», снимает «внесите сразу»", () => {
  const late = cashflowView(input({ operations: [...income, tax("2026-11-15", "-281785")] }));
  assert.equal(late.taxTarget.quarters[2].state, "probable");
  assert.equal(late.taxTarget.otherPaidMinor, "0");
  assert.ok(late.taxTarget.notes.includes("Вероятно, просроченный аванс 130 за III квартал — подтвердите: внесите декларацию в архив AEAT."));

  const fourth = op({ date: "2026-11-10", minor: "1000000", invoice });
  const year = cashflowView(input({ today: "2027-02-15", regime: normal, operations: [fourth, tax("2027-02-12", "-200000")] }));
  assert.deepEqual(year.taxTarget.carryover, []);
  assert.equal(year.taxTarget.otherPaidMinor, "0");
  assert.deepEqual(year.taxTarget.sources.payments.rows.map(row => [row.kind, row.minor, row.quarter]), [["probable", "200000", 4]]);
  assert.ok(year.taxTarget.notes.includes("Вероятно, просроченный аванс 130 за IV квартал 2026 — подтвердите: внесите декларацию в архив AEAT."));
  assert.equal(year.taxTarget.notes.some(note => note.includes("внесите сразу")), false);
  assert.equal(year.spain.envelopes.find(row => row.id === "taxes")!.lines.some(row => row.label.startsWith("Не внесено")), false);
});
