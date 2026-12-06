// Review 3 of the cashflow: a declaration without its payment is not «filed 0». Since review 2 of the installed fixes a tax
// payment that cannot be told for sure — another amount in the window, several of them, one after the deadline — makes the
// quarter «требует сверки» (kept in the reserve, neither paid nor a debt) instead of «вероятно уплачен».
import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveInput } from "../../src/core/tax-archive/model.ts";
import type { CashflowInput, CashOperation } from "../../src/core/cashflow/view.ts";
// «Обзор» with the one distribution of tax payments, as `cashflowState` counts it (review 3: no second path).
import { settledView as cashflowView } from "../helpers/settled.ts";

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
  assert.deepEqual(quarters(view), [[1, null, "0", "before_start"], [2, "0", "0", "nothing"], [3, null, "287221", "review"], [4, null, "74883", "accruing"]]);
  assert.ok(view.taxTarget.notes.includes("Декларация 130 за III квартал в архиве, платёж не внесён — добавьте платёж (для negativa — платёж 0,00 €)."));
  assert.equal(view.taxTarget.notes.some(note => note.startsWith("Декларация 130 за II квартал")), false);
  // Without the bank charge the III quarter stays overdue: its sum does not move into the IV.
  const unpaid = cashflowView(input({ archiveDeclarations: declarations }));
  assert.deepEqual(quarters(unpaid).slice(2), [[3, null, "287221", "overdue"], [4, null, "74883", "accruing"]]);
});

test("несколько «Pago de impuestos» в окне квартала — «требует сверки», не просрочка и не «оплачено»; оба списания — кандидаты", () => {
  const view = cashflowView(input({ operations: [...income, tax("2026-10-20", "-281785"), tax("2026-10-20", "-45000")] }));
  assert.equal(view.taxTarget.quarters[2].state, "review");
  assert.equal(view.taxTarget.paidMinor, "0");
  assert.equal(view.taxTarget.otherPaidMinor, "326785");
  assert.deepEqual(view.taxTarget.sources.payments.rows.map(row => [row.kind, row.minor, row.quarter]), [["other", "281785", null], ["other", "45000", null]]);
  assert.ok(view.taxTarget.notes.includes("Аванс 130 за III квартал требует сверки: есть налоговые списания, которые нельзя однозначно отнести к этому сроку — выберите платёж в «Бюджете» или внесите декларацию в архив AEAT."));
  assert.equal(view.setAside?.overdueMinor, "0");
});

test("платёж после срока при просроченном квартале — «требует сверки» (возможно, поздняя оплата), не «внесите сразу»", () => {
  const late = cashflowView(input({ operations: [...income, tax("2026-11-15", "-281785")] }));
  assert.equal(late.taxTarget.quarters[2].state, "review");
  assert.ok(late.taxTarget.notes.includes("Аванс 130 за III квартал требует сверки: налоговое списание после срока — возможно, поздняя оплата — выберите платёж в «Бюджете» или внесите декларацию в архив AEAT."));

  const fourth = op({ date: "2026-11-10", minor: "1000000", invoice });
  const year = cashflowView(input({ today: "2027-02-15", regime: normal, operations: [fourth, tax("2027-02-12", "-200000")] }));
  assert.deepEqual(year.taxTarget.carryover, [{ year: 2026, quarter: 4, dueOn: "2027-02-01", unpaidMinor: "200000", review: true }]);
  assert.deepEqual(year.taxTarget.sources.payments.rows.map(row => [row.kind, row.minor, row.quarter]), [["other", "200000", null]]);
  assert.ok(year.taxTarget.notes.includes("Аванс 130 за IV квартал 2026 требует сверки — выберите платёж в «Бюджете»."));
  assert.equal(year.taxTarget.notes.some(note => note.includes("внесите сразу")), false);
  const lines = year.spain.envelopes.find(row => row.id === "taxes")!.lines.map(row => row.label);
  assert.equal(lines.some(label => label.startsWith("Не внесено")), false);
  assert.ok(lines.includes("Требует сверки: IV квартал 2026, срок 01.02.2027"));
});
