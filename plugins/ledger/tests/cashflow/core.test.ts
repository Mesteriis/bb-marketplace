import assert from "node:assert/strict";
import { test } from "node:test";
import type { CashflowInput, CashOperation } from "../../src/core/cashflow/view.ts";
// «Обзор» with the one distribution of tax payments, as `cashflowState` counts it (review 3: no second path).
import { settledView as cashflowView } from "../helpers/settled.ts";
import { cashflowViewSchema } from "../../src/core/cashflow/contract.ts";

const today = "2026-12-03";
const account = (id: string, country: string, currencies: string[], extra: Partial<CashflowInput["accounts"][number]> = {}) =>
  ({ id, title: `Банк ${id}`, country, kind: "current" as const, purpose: "personal" as const, currencies, archived: false, ...extra });

let serial = 0;
const op = (fields: Partial<CashOperation> & Pick<CashOperation, "date" | "minor">): CashOperation => ({
  account: "BBVA-AUT", id: `op${++serial}`, currency: "EUR", description: "Синтетика", accountTitle: "Банк BBVA-AUT",
  region: "ES", sphere: "personal", category: null, source: "default", invoice: null, expense: null, subscription: null, ...fields,
});
const invoice = { archive: "a", year: 2026, number: 1 };
const normal = { method: "normal" as const, activity: "professional" as const, startsOn: null, source: "Синтетический режим", confirmed: false };
const simplified = { method: "simplified" as const, activity: "professional" as const, startsOn: "2026-06-02",
  source: "Профиль IRPF: синтетическая gestoría, модель 036", confirmed: true };

function input(over: Partial<CashflowInput> = {}): CashflowInput {
  return {
    today, accounts: [], balances: [], operations: [], subscriptions: [], upcoming: [], compensations: [], archivePayments: [],
    vat: null, regime: normal, ...over,
  };
}
const envelope = (region: { envelopes: { id: string }[] }, id: string) => {
  const found = region.envelopes.find(row => row.id === id);
  assert.ok(found, `нет конверта ${id}`);
  return found as ReturnType<typeof cashflowView>["spain"]["envelopes"][number];
};

test("на счетах: Испания и Россия порознь, USD отдельно от EUR, кредитка — минус, устаревший остаток и «нет данных»", () => {
  const view = cashflowView(input({
    accounts: [
      account("BBVA-AUT", "ES", ["EUR"], { purpose: "business" }),
      account("REV", "LT", ["EUR", "USD"]),
      account("NOBAL", "ES", ["EUR"]),
      account("TB", "RU", ["RUB"]),
      account("TCARD", "RU", ["RUB"], { kind: "credit" }),
      account("OLD", "ES", ["EUR"], { closedOn: "2026-06-01" }),
    ],
    balances: [
      { account: "BBVA-AUT", currency: "EUR", product: "main", on: "2026-12-01", minor: "1000000" },
      { account: "REV", currency: "EUR", product: "main", on: "2026-11-20", minor: "200000" },
      { account: "REV", currency: "USD", product: "main", on: "2026-12-02", minor: "50000" },
      { account: "TB", currency: "RUB", product: "main", on: "2026-12-02", minor: "15000000" },
      { account: "TCARD", currency: "RUB", product: "card", on: "2026-12-02", minor: "-3000000" },
      { account: "OLD", currency: "EUR", product: "main", on: "2026-05-30", minor: "999999" },
    ],
  }));
  assert.deepEqual(view.spain.totals, [
    { currency: "EUR", minor: "1200000", partial: true }, { currency: "USD", minor: "50000", partial: false },
  ]);
  assert.deepEqual(view.russia.totals, [{ currency: "RUB", minor: "12000000", partial: false }]);
  assert.deepEqual(view.spain.lines.map(row => [row.account, row.currency, row.minor, row.on, row.stale]), [
    ["BBVA-AUT", "EUR", "1000000", "2026-12-01", false],
    ["NOBAL", "EUR", null, null, false],
    ["REV", "EUR", "200000", "2026-11-20", true],
    ["REV", "USD", "50000", "2026-12-02", false],
  ]);
  assert.deepEqual(view.russia.lines.map(row => [row.account, row.minor, row.debt]), [["TB", "15000000", false], ["TCARD", "-3000000", true]]);
  assert.equal(envelope(view.russia, "credit").minor, "-3000000");
  // Free in Russia: on accounts (the card already a minus) less the subscriptions, the card not taken twice.
  assert.equal(envelope(view.russia, "free").minor, "12000000");
  assert.equal(view.russia.note, "Налогов нет: НДФЛ удерживает работодатель.");
  assert.doesNotThrow(() => cashflowViewSchema.parse(view));
});

// Review 2: an archive payment pays its own quarter only, up to what it asks — II quarter's 2 500 € no longer covers the
// rest of the I quarter: 1 500 € of a 2 000 € estimate with no filed result «требует сверки» (the filed sum is unknown).
test("аванс 130: чистый доход 30 000 € → 6 000 € за год; архив I 1 500 € и II 2 500 € — I требует сверки 500 €, II оплачен; квартал и срок из календаря", () => {
  const view = cashflowView(input({
    accounts: [account("BBVA-AUT", "ES", ["EUR"], { purpose: "business" }), account("TB", "RU", ["RUB"])],
    operations: [
      // I: 10 000 € → 2 000 €; II: +15 000 € − 3 000 € → 4 400 € (+2 400 €); III: − 2 000 € → 4 000 € (0); IV: +10 000 € → 6 000 € (+1 600 €).
      op({ date: "2026-02-10", minor: "1000000", invoice, sphere: "business", category: "income-clients" }),
      op({ date: "2026-05-10", minor: "1500000", invoice }),
      op({ date: "2026-05-01", minor: "-300000", sphere: "business", expense: { projectId: "p", expenseId: "e1" } }),
      op({ date: "2026-08-01", minor: "-200000", subscription: { id: "s-ai", title: "ИИ-сервис" } }),
      op({ date: "2026-11-10", minor: "1000000", invoice }),
      // Not income: a transfer from a friend without an invoice; a refund of last year; Russian salary.
      op({ date: "2026-04-01", minor: "900000" }),
      op({ date: "2025-12-20", minor: "800000", invoice }),
      op({ account: "TB", region: "RU", currency: "RUB", date: "2026-11-05", minor: "25000000", sphere: "employment", category: "income-salary" }),
      // Not a deduction: a personal purchase and a charge a client reimburses.
      op({ date: "2026-07-01", minor: "-90000" }),
      op({ date: "2026-07-02", minor: "-40000", sphere: "business", source: "owner", subscription: { id: "s-client", title: "Сервис клиента" } }),
    ],
    subscriptions: [
      { id: "s-ai", title: "ИИ-сервис", region: "ES", currency: "EUR", sphere: "business", category: "subscriptions", reimbursedBy: null },
      { id: "s-client", title: "Сервис клиента", region: "ES", currency: "EUR", sphere: "business", category: null, reimbursedBy: "client" },
    ],
    archivePayments: [
      { id: "p1", model: "130", year: 2026, quarter: 1, paidOn: "2026-04-20", minor: "150000", bank: null },
      { id: "p2", model: "130", year: 2026, quarter: 2, paidOn: "2026-07-20", minor: "250000", bank: null },
      { id: "p3", model: "303", year: 2026, quarter: 2, paidOn: "2026-07-20", minor: "70000", bank: null },
      { id: "p4", model: "130", year: 2025, quarter: 4, paidOn: "2026-01-30", minor: "99900", bank: null },
    ],
  }));
  const target = view.taxTarget;
  assert.equal(target.review, "needs_review");
  assert.equal(target.year, 2026);
  assert.equal(target.status, "estimated");
  assert.equal(target.incomeMinor, "3500000");
  assert.equal(target.expensesMinor, "500000");
  assert.equal(target.netMinor, "3000000");
  assert.equal(target.advanceMinor, "600000");
  assert.equal(target.paidMinor, "390000");
  assert.equal(target.paidKnown, true);
  assert.equal(target.otherPaidMinor, "0");
  assert.equal(target.dueMinor, "210000");
  assert.deepEqual(target.quarter, { form: "130", quarter: 4, year: 2026, from: "2026-10-01", through: "2026-12-31", dueOn: "2027-02-01",
    certainty: "statutory" });
  assert.deepEqual(target.quarters.map(row => [row.quarter, row.accruedMinor, row.paidMinor, row.unpaidMinor, row.state]), [
    [1, "200000", "150000", "50000", "review"], [2, "240000", "240000", "0", "paid"], [3, "0", "0", "0", "nothing"],
    [4, "160000", "0", "160000", "accruing"],
  ]);
  assert.deepEqual(target.sources.expenses.rows.map(row => [row.date, row.minor, row.reason]),
    [["2026-05-01", "300000", "expense"], ["2026-08-01", "200000", "subscription"]]);
  assert.deepEqual(target.sources.income.rows.map(row => row.date), ["2026-02-10", "2026-05-10", "2026-11-10"]);
  assert.deepEqual(target.sources.payments.rows.map(row => [row.date, row.minor, row.kind]),
    [["2026-04-20", "150000", "archive"], ["2026-07-20", "250000", "archive"]]);
  // The tax envelope carries the same remainder by quarter and the review mark; IVA has no data.
  const taxes = envelope(view.spain, "taxes");
  assert.equal(taxes.minor, "210000");
  assert.equal(taxes.review, "needs_review");
  assert.deepEqual(taxes.lines.map(row => [row.label, row.minor]), [
    ["Требует сверки: I квартал 2026, срок 20.04.2026", "50000"], ["Начислено за IV квартал на сегодня, срок 01.02.2027", "160000"],
    ["IVA не считается: нет данных", null],
  ]);
});

test("российская зарплата не попадает в налоговую цель Испании", () => {
  const view = cashflowView(input({
    operations: [op({ account: "TB", region: "RU", currency: "RUB", date: "2026-11-05", minor: "25000000", invoice,
      sphere: "employment", category: "income-salary" })],
  }));
  assert.equal(view.taxTarget.incomeMinor, "0");
  assert.equal(view.taxTarget.advanceMinor, "0");
  assert.equal(view.taxTarget.paidKnown, false);
  assert.ok(view.taxTarget.notes.includes("Нет данных об уплате авансов: внесено считается 0."));
});

test("«Pago de impuestos» с любого счёта Испании: аванс квартала по сумме и окну, связанный с архивом — один раз, прочее — отдельно", () => {
  const view = cashflowView(input({
    operations: [
      op({ date: "2026-06-30", minor: "5000000", invoice }),
      op({ account: "BBVA-PER", accountTitle: "Банк BBVA-PER", date: "2026-07-20", minor: "-1000000",
        description: "Pago de impuestos · Nrc. 0000AAAA1111 · NRC. 0000AAAA1111", sphere: "business", category: "taxes" }),
      // Paid in January for the last quarter of 2025: in the window of 2025, not a payment of 2026 at all.
      op({ date: "2026-01-25", minor: "-90000", description: "PAGO DE IMPUESTOS NRC 0000BBBB2222" }),
      // Renta in June: not an advance.
      op({ date: "2026-06-25", minor: "-30000", description: "Pago de impuestos NRC 0000DDDD4444" }),
      // Linked to an archive payment already: counted once, from the archive.
      op({ id: "bank-matched", date: "2026-04-17", minor: "-120000", description: "Pago de impuestos NRC 0000CCCC3333" }),
    ],
    archivePayments: [{ id: "p1", model: "130", year: 2026, quarter: 1, paidOn: "2026-04-17", minor: "120000",
      bank: { account: "BBVA-AUT", operationId: "bank-matched" } }],
  }));
  const target = view.taxTarget;
  // The tax payment is not an expense of the activity.
  assert.equal(target.expensesMinor, "0");
  assert.equal(target.advanceMinor, "1000000");
  assert.equal(target.paidMinor, "1120000");
  assert.equal(target.otherPaidMinor, "30000");
  assert.equal(target.dueMinor, "0");
  assert.deepEqual(target.sources.payments.rows.map(row => [row.date, row.minor, row.kind, row.quarter, row.deadline]), [
    ["2026-04-17", "120000", "archive", 1, "2026-04-20"],
    ["2026-06-25", "30000", "other", null, null],
    ["2026-07-20", "1000000", "bank", 2, "2026-07-20"],
  ]);
});

test("конверты Испании: «Свободно» = на счетах − налоги − соцстрах − подписки; возмещение не прибавляется; «под вопросом» вне", () => {
  const payment = (subscriptionId: string, title: string, date: string, minor: string, extra: object = {}) => ({
    subscriptionId, title, date, minor, currency: "EUR", region: "ES" as const, sphere: "personal" as const,
    state: "active" as const, reimbursedBy: null, ...extra,
  });
  const view = cashflowView(input({
    accounts: [account("BBVA-AUT", "ES", ["EUR"], { purpose: "business" }), account("BBVA-PER", "ES", ["EUR"])],
    balances: [
      { account: "BBVA-AUT", currency: "EUR", product: "main", on: "2026-12-02", minor: "300000" },
      { account: "BBVA-PER", currency: "EUR", product: "main", on: "2026-12-02", minor: "700000" },
    ],
    operations: [op({ date: "2026-02-10", minor: "1000000", invoice })],
    subscriptions: [
      { id: "reta", title: "Соцстрах autónomo", region: "ES", currency: "EUR", sphere: "business", category: "social-security", reimbursedBy: null },
      { id: "film", title: "Кино", region: "ES", currency: "EUR", sphere: "personal", category: "subscriptions", reimbursedBy: null },
      { id: "ai", title: "ИИ", region: "ES", currency: "EUR", sphere: "business", category: "subscriptions", reimbursedBy: null },
      { id: "jira", title: "Трекер клиента", region: "ES", currency: "EUR", sphere: "business", category: null, reimbursedBy: "client" },
      { id: "gym", title: "Зал", region: "ES", currency: "EUR", sphere: "personal", category: null, reimbursedBy: null },
      { id: "ru", title: "Музыка", region: "RU", currency: "RUB", sphere: "personal", category: null, reimbursedBy: null },
    ],
    upcoming: [
      payment("reta", "Соцстрах autónomo", "2026-12-30", "29400", { sphere: "business" }),
      payment("film", "Кино", "2026-12-10", "1500"),
      payment("ai", "ИИ", "2026-12-15", "2000", { sphere: "business" }),
      payment("jira", "Трекер клиента", "2026-12-20", "1000", { sphere: "business", reimbursedBy: "client" }),
      payment("gym", "Зал", "2026-12-12", "4000", { state: "maybe_cancelled" }),
      { ...payment("ru", "Музыка", "2026-12-11", "29900"), currency: "RUB", region: "RU" as const },
    ],
    compensations: [{ clientId: "client", client: "Клиент А", currency: "EUR", minor: "5000" }],
    clients: [{ id: "client", name: "Клиент А" }],
  }));
  const spain = view.spain;
  assert.equal(envelope(spain, "accounts").minor, "1000000");
  assert.equal(envelope(spain, "taxes").minor, "200000");
  assert.equal(envelope(spain, "social").minor, "29400");
  assert.ok(envelope(spain, "social").note.includes("30.12.2026"));
  const subscriptions = envelope(spain, "subscriptions");
  assert.equal(subscriptions.minor, "4500");
  assert.deepEqual(subscriptions.lines.map(row => [row.label, row.minor]), [
    ["Личные", "1500"], ["Autónomo", "3000"], ["из них возмещает клиент", "1000"], ["Под вопросом, не входит", "4000"],
  ]);
  const back = envelope(spain, "reimbursable");
  assert.equal(back.minor, "6000");
  assert.deepEqual(back.lines.map(row => [row.label, row.minor]), [["Клиент А", "6000"]]);
  // 10 000 − 2 000 − 294 − 45 = 7 661 €; the 60 € coming back are not added.
  assert.equal(envelope(spain, "free").minor, "766100");
  assert.equal(envelope(view.russia, "subscriptions").minor, "29900");
  // Set aside: 2 000 € needed by 01.02.2027, 3 000 € already on the autónomo account — nothing to move.
  // The I quarter is past its deadline: the whole of it at once, nothing spread over months.
  assert.deepEqual(view.setAside, { overdueMinor: "200000", neededMinor: "0", reservedMinor: "200000", monthlyMinor: "0", months: 2,
    dueOn: "2027-02-01", review: "needs_review" });
});

test("отложить: недостающее делится поровну по месяцам до срока, вверх до цента", () => {
  const view = cashflowView(input({
    accounts: [account("BBVA-AUT", "ES", ["EUR"], { purpose: "business" })],
    balances: [{ account: "BBVA-AUT", currency: "EUR", product: "main", on: "2026-12-02", minor: "50000" }],
    operations: [op({ date: "2026-10-10", minor: "1000001", invoice })],
  }));
  assert.equal(view.taxTarget.advanceMinor, "200000");
  assert.deepEqual(view.setAside, { overdueMinor: "0", neededMinor: "200000", reservedMinor: "50000", monthlyMinor: "50000", months: 2,
    dueOn: "2027-02-01", review: "needs_review" });
});

test("без счетов и операций — пустые состояния, а не нули под видом данных", () => {
  const view = cashflowView(input());
  assert.deepEqual(view.spain.totals, []);
  assert.equal(envelope(view.spain, "accounts").minor, null);
  assert.equal(envelope(view.spain, "free").minor, null);
  assert.equal(envelope(view.spain, "social").minor, null);
  assert.equal(envelope(view.spain, "social").note, "Нет данных о квоте RETA");
  assert.equal(envelope(view.russia, "accounts").minor, null);
});

test("квота RETA без подписки — по последнему списанию «Соцстрах» за 45 дней, через месяц", () => {
  const view = cashflowView(input({
    operations: [op({ date: "2026-11-28", minor: "-29400", category: "social-security", sphere: "business" })],
  }));
  const social = envelope(view.spain, "social");
  assert.equal(social.minor, "29400");
  assert.ok(social.note.includes("28.12.2026"));
});

test("IVA 303 квартала — по подтверждённым квотам, тоже оценка", () => {
  const view = cashflowView(input({
    vat: [
      { side: "output", recognizedOn: "2026-10-15", vatMinor: "21000" },
      { side: "deductible", recognizedOn: "2026-11-15", vatMinor: "4200" },
    ],
  }));
  const taxes = envelope(view.spain, "taxes");
  assert.equal(taxes.minor, "16800");
  assert.deepEqual(taxes.lines.map(row => [row.label, row.minor]), [
    ["Начислено за IV квартал на сегодня, срок 01.02.2027", "0"], ["IVA 303 · IV квартал", "16800"],
  ]);
});

test("estimación directa simplificada с начала деятельности: 5 % gastos de difícil justificación, до начала — пусто", () => {
  const operations = [
    op({ date: "2026-03-10", minor: "900000", invoice }),
    op({ date: "2026-05-20", minor: "-70000", sphere: "business" }),
    op({ date: "2026-07-10", minor: "3500000", invoice }),
    op({ date: "2026-08-01", minor: "-500000", sphere: "business", source: "owner" }),
  ];
  const third = cashflowView(input({ today: "2026-09-15", operations, regime: simplified })).taxTarget;
  assert.deepEqual([third.incomeMinor, third.expensesMinor, third.netMinor, third.allowanceMinor, third.advanceMinor],
    ["3500000", "500000", "3000000", "150000", "570000"]);
  assert.deepEqual(third.regime, { method: "simplified", startsOn: "2026-06-02", source: "Профиль IRPF: синтетическая gestoría, модель 036", confirmed: true });
  assert.equal(third.quarter?.dueOn, "2026-10-20");
  assert.equal(third.assumptions[0], "Авансы 20 % по модели 130 с начала года деятельности (02.06.2026).");
  // The fourth quarter of 2026: 10 % up to 3 000 € (DA 67 LIRPF) gives 5 400 € cumulative, below the 5 700 € already
  // accrued: the fourth quarter's own advance is 0 and model 130 returns nothing.
  const fourth = cashflowView(input({ operations, regime: simplified })).taxTarget;
  assert.deepEqual([fourth.allowanceMinor, fourth.advanceMinor], ["300000", "570000"]);
  assert.deepEqual(fourth.quarters.map(row => [row.quarter, row.accruedMinor, row.state]),
    [[1, "0", "before_start"], [2, "0", "nothing"], [3, "570000", "overdue"], [4, "0", "accruing"]]);
  // Under the normal method there is no allowance.
  assert.equal(cashflowView(input({ operations })).taxTarget.allowanceMinor, null);
});
