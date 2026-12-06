// Review 2 of the cashflow: a filed model 130 outranks Ledger's estimate; a lone «Pago de impuestos» in a quarter's
// window without the archive is a probable advance waiting for confirmation, not an overdue quarter.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CashflowInput, CashOperation } from "../../src/core/cashflow/view.ts";
// «Обзор» with the one distribution of tax payments, as `cashflowState` counts it (review 3: no second path).
import { settledView as cashflowView } from "../helpers/settled.ts";

const invoice = { archive: "a", year: 2026, number: 1 };
const simplified = { method: "simplified" as const, activity: "professional" as const, startsOn: "2026-06-02", source: "Синтетический профиль",
  confirmed: true };
let serial = 0;
const op = (fields: Partial<CashOperation> & Pick<CashOperation, "date" | "minor">): CashOperation => ({
  account: "PER", id: `q${++serial}`, currency: "EUR", description: "Синтетика", accountTitle: "Банк PER", region: "ES",
  sphere: "personal", category: null, source: "default", invoice: null, expense: null, subscription: null, ...fields,
});
// III quarter: net 15 116,90 € → Ledger's estimate 2 872,21 €; IV: +5 000 € → cumulative 3 621,04 €.
const income = [op({ date: "2026-08-10", minor: "1511690", invoice }), op({ date: "2026-11-10", minor: "500000", invoice })];
const paidThird = op({ id: "tax-3t", date: "2026-10-20", minor: "-281785", description: "Pago de impuestos · Nrc. 0000AAAA1111 · NRC. 0000AAAA1111",
  sphere: "business", category: "taxes" });
const declarations = [
  { id: "d2", model: "130", year: 2026, quarter: 2 },
  { id: "d3", model: "130", year: 2026, quarter: 3 },
];
const payment3 = { id: "p3", declarationId: "d3", model: "130", year: 2026, quarter: 3, paidOn: "2026-10-20", minor: "281785", bank: null };
const input = (over: Partial<CashflowInput>): CashflowInput => ({
  today: "2026-12-03", accounts: [], balances: [], operations: [...income, paidThird], subscriptions: [], upcoming: [], compensations: [],
  archivePayments: [], archiveDeclarations: [], vat: null, regime: simplified, ...over,
});
const quarters = (view: ReturnType<typeof cashflowView>) => view.taxTarget.quarters.map(row =>
  [row.quarter, row.estimateMinor, row.filedMinor, row.accruedMinor, row.unpaidMinor, row.state]);
const taxesOf = (view: ReturnType<typeof cashflowView>) => view.spain.envelopes.find(row => row.id === "taxes")!;

test("факты владельца на 03.12.2026: 2T подана с результатом −100, 3T подана на 2 817,85 € и уплачена 20.10 — III уплачен, отложить только IV", () => {
  // The negativa of 2T is filed with a payment of 0,00 €.
  const negativa = { id: "p2", declarationId: "d2", model: "130", year: 2026, quarter: 2, paidOn: "2026-07-20", minor: "0", bank: null };
  const view = cashflowView(input({ archiveDeclarations: declarations, archivePayments: [negativa, payment3] }));
  assert.deepEqual(quarters(view), [
    [1, null, null, "0", "0", "before_start"],
    [2, "0", "0", "0", "0", "nothing"],
    [3, "287221", "281785", "281785", "0", "paid"],
    [4, "80319", null, "80319", "80319", "accruing"],
  ]);
  assert.equal(view.taxTarget.advanceMinor, "362104");
  assert.equal(view.taxTarget.paidMinor, "281785");
  assert.equal(view.taxTarget.dueMinor, "80319");
  assert.equal(view.taxTarget.otherPaidMinor, "0");
  // The bank charge is the same payment as the archive's: listed once.
  assert.deepEqual(view.taxTarget.sources.payments.rows.map(row => [row.kind, row.date, row.minor, row.quarter]),
    [["archive", "2026-07-20", "0", 2], ["archive", "2026-10-20", "281785", 3]]);
  const taxes = taxesOf(view);
  assert.equal(taxes.minor, "80319");
  assert.deepEqual(taxes.lines.map(row => [row.label, row.minor]), [
    ["Начислено за IV квартал на сегодня, срок 01.02.2027", "80319"], ["IVA не считается: нет данных", null],
  ]);
  assert.deepEqual(view.setAside, { overdueMinor: "0", neededMinor: "80319", reservedMinor: null, monthlyMinor: "26773", months: 2, dueOn: "2027-02-01",
    review: "needs_review" });
});

// Review 2 of the installed fixes: a lone debit of another amount than the estimate is a candidate, not «probably paid» —
// the quarter «требует сверки»: kept in the reserve, neither paid nor a debt, until the owner says which payment it was.
test("без архива: одно «Pago de impuestos» в окне III квартала не той суммой — «требует сверки», не просрочка и не «оплачено»", () => {
  const view = cashflowView(input({}));
  assert.deepEqual(quarters(view), [
    [1, null, null, "0", "0", "before_start"],
    [2, "0", null, "0", "0", "nothing"],
    [3, "287221", null, "287221", "287221", "review"],
    [4, "74883", null, "74883", "74883", "accruing"],
  ]);
  assert.equal(view.taxTarget.paidMinor, "0");
  assert.equal(view.taxTarget.otherPaidMinor, "281785");
  assert.equal(view.taxTarget.dueMinor, "362104");
  assert.deepEqual(view.taxTarget.sources.payments.rows.map(row => [row.kind, row.date, row.minor, row.quarter, row.deadline]),
    [["other", "2026-10-20", "281785", null, null]]);
  assert.ok(view.taxTarget.notes.includes("Аванс 130 за III квартал требует сверки: есть налоговые списания, которые нельзя однозначно отнести к этому сроку — выберите платёж в «Бюджете» или внесите декларацию в архив AEAT."));
  assert.deepEqual(taxesOf(view).lines.map(row => [row.label, row.minor]), [["Требует сверки: III квартал 2026, срок 20.10.2026", "287221"],
    ["Начислено за IV квартал на сегодня, срок 01.02.2027", "74883"], ["IVA не считается: нет данных", null]]);
  assert.equal(view.setAside?.neededMinor, "362104");
});

test("связь платежа архива с банковской операцией (taxPlanning.matchPayment) не даёт двойного счёта с поданной суммой", () => {
  const view = cashflowView(input({ archiveDeclarations: declarations,
    archivePayments: [{ ...payment3, paidOn: "2026-10-21", bank: { account: "PER", operationId: "tax-3t" } }] }));
  assert.equal(view.taxTarget.paidMinor, "281785");
  assert.equal(view.taxTarget.quarters[2].state, "paid");
  assert.deepEqual(view.taxTarget.sources.payments.rows.map(row => [row.kind, row.minor]), [["archive", "281785"]]);
  assert.equal(view.taxTarget.otherPaidMinor, "0");
});

const normal = { method: "normal" as const, activity: "professional" as const, startsOn: null, source: "Синтетический режим", confirmed: false };
const fourth = op({ date: "2026-11-10", minor: "1000000", invoice });
const tax = (date: string, minor: string) => op({ date, minor, description: "Pago de impuestos NRC 0000CCCC3333", sphere: "business", category: "taxes" });

test("просрочка не растягивается: 21.04.2026 I квартал 1 900 € не внесён — внести сразу, помесячно только начисляемое", () => {
  const view = cashflowView(input({ today: "2026-04-21", regime: normal, operations: [op({ date: "2026-02-10", minor: "950000", invoice })] }));
  assert.equal(view.taxTarget.quarters[0].state, "overdue");
  assert.deepEqual(view.setAside, { overdueMinor: "190000", neededMinor: "0", reservedMinor: null, monthlyMinor: "0", months: 3,
    dueOn: "2026-07-20", review: "needs_review" });
});

test("после 30.01 неоплаченный IV квартал прошлого года не исчезает; уплаченный 20.01 — засчитан прошлому году, не «другие»", () => {
  const unpaid = cashflowView(input({ today: "2027-02-15", regime: normal, operations: [fourth] }));
  assert.equal(unpaid.taxTarget.year, 2027);
  assert.deepEqual(unpaid.taxTarget.carryover, [{ year: 2026, quarter: 4, dueOn: "2027-02-01", unpaidMinor: "200000" }]);
  assert.equal(unpaid.taxTarget.notes[0], "Не внесён аванс 130 за IV квартал 2026 — внесите сразу.");
  const taxes = taxesOf(unpaid);
  assert.deepEqual(taxes.lines[0], { label: "Не внесено: IV квартал 2026, срок 01.02.2027", minor: "200000" });
  // 2027 cannot be counted without the turnover of 2025, the debt of 2026 still is.
  assert.equal(taxes.minor, "200000");
  assert.equal(unpaid.setAside?.overdueMinor, "200000");

  const paid = cashflowView(input({ today: "2027-02-15", regime: normal, operations: [fourth, tax("2027-01-20", "-200000")] }));
  assert.deepEqual(paid.taxTarget.carryover, []);
  assert.equal(paid.taxTarget.otherPaidMinor, "0");
  assert.deepEqual(paid.taxTarget.sources.payments.rows, []);
});

test("все кварталы внесены (25.01.2027) — «Налоги» 0, «Отложить» 0 с пояснением", () => {
  const view = cashflowView(input({ today: "2027-01-25", regime: normal, operations: [fourth, tax("2027-01-20", "-200000")] }));
  assert.equal(view.taxTarget.year, 2026);
  assert.equal(view.taxTarget.quarters[3].state, "paid");
  const taxes = taxesOf(view);
  assert.equal(taxes.minor, "0");
  assert.deepEqual(taxes.lines[0], { label: "Авансы 130 за 2026 внесены", minor: "0" });
  assert.deepEqual(view.setAside, { overdueMinor: "0", neededMinor: "0", reservedMinor: null, monthlyMinor: "0", months: 0, dueOn: null,
    review: "needs_review" });
});
