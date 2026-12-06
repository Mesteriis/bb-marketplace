import assert from "node:assert/strict";
import { test } from "node:test";
import { categoryList } from "../../src/core/personal/categories.ts";
import { annualObligation, mandatoryMonth, type RecurringPayment } from "../../src/core/budget/mandatory.ts";
import { archive, dues, quarterly } from "../review2/dues.ts";
import { limitFor, proposeLimits, uncategorizedShare } from "../../src/core/budget/limits.ts";
import { budgetMonth, type BudgetOperation } from "../../src/core/budget/month.ts";

const categories = categoryList([{ id: "rent", name: "Аренда жилья", type: "expense", hidden: false }]);
const rent: RecurringPayment = {
  id: "rent-1", title: "Аренда", region: "ES", currency: "EUR", period: "month", nextDate: "2026-12-28", expectedMinor: "120000",
  minMinor: "115000", maxMinor: "140000", category: "rent", owner: null, operations: [],
};
const social: RecurringPayment = {
  id: "reta", title: "Cuota RETA", region: "ES", currency: "EUR", period: "month", nextDate: "2027-01-01", expectedMinor: "8856",
  category: "social-security", owner: null, operations: [{ account: "bbva", id: "s12", date: "2026-12-01", minor: "-8856" }],
};
const netflix: RecurringPayment = {
  id: "nf", title: "Netflix", region: "ES", currency: "EUR", period: "month", nextDate: "2026-12-07", expectedMinor: "999",
  category: "subscriptions", owner: null, operations: [],
};
// 130: III quarter paid by the archive, IV quarter accruing (due 30.01).
const taxes = dues([quarterly("130", 2026, 3, "2026-10-20", "40000", true, "Модель 130 · III квартал"),
  quarterly("130", 2026, 4, "2027-01-30", "50000", false, "Модель 130 · IV квартал")], { archive: [archive("130", 2026, 3, "2026-10-19", "40000")] });

test("обязательные: аренда ожидается, соцстрах оплачен, аванс 130 со сроком 30.01 — в январе, а не в декабре", () => {
  const december = mandatoryMonth({ month: "2026-12", today: "2026-12-10", categories, recurring: [rent, social, netflix], taxes, credits: [] });
  assert.deepEqual(december.ES.rows.map(row => [row.date, row.title, row.minor, row.minMinor, row.maxMinor, row.status]), [
    ["2026-12-01", "Cuota RETA", "8856", null, null, "paid"],
    ["2026-12-28", "Аренда", "120000", "115000", "140000", "expected"],
  ]);
  assert.deepEqual([december.ES.totalMinor, december.ES.paidMinor, december.ES.leftMinor], ["128856", "8856", "120000"]);
  const january = mandatoryMonth({ month: "2027-01", today: "2026-12-10", categories, recurring: [rent, social, netflix], taxes, credits: [] });
  assert.deepEqual(january.ES.rows.map(row => [row.date, row.title, row.minor, row.status, row.review]), [
    ["2027-01-01", "Cuota RETA", "8856", "expected", null],
    ["2027-01-28", "Аренда", "120000", "expected", null],
    ["2027-01-30", "Модель 130 · IV квартал", "50000", "expected", "needs_review"],
  ]);
  assert.deepEqual([january.ES.totalMinor, january.ES.paidMinor, january.ES.leftMinor], ["178856", "0", "178856"]);
});

test("обязательные: слово владельца выше категории; просрочено после допуска; кредитка — без суммы и вне итога; Россия отдельно", () => {
  const ownNetflix = { ...netflix, nextDate: "2026-12-05", owner: true };
  const notRent = { ...rent, owner: false };
  const phone: RecurringPayment = { id: "mts", title: "Связь", region: "RU", currency: "RUB", period: "month", nextDate: "2026-12-03",
    expectedMinor: "60000", category: "telecom", owner: null, operations: [] };
  const view = mandatoryMonth({ month: "2026-12", today: "2026-12-10", categories, recurring: [ownNetflix, notRent, phone], taxes: [],
    credits: [{ account: "tb-credit", title: "Т-Банк кредитка", region: "RU", currency: "RUB", debtMinor: "1500000" }] });
  assert.deepEqual(view.ES.rows.map(row => [row.title, row.status, row.source]), [["Netflix", "overdue", "owner"]]);
  assert.deepEqual(view.RU.rows.map(row => [row.title, row.minor, row.status, row.currency]), [
    ["Связь", "60000", "overdue", "RUB"], ["Т-Банк кредитка", null, "decision", "RUB"]]);
  assert.deepEqual([view.RU.totalMinor, view.RU.leftMinor], ["60000", "60000"]);
});

test("годовая 100: 60 % до 30.06 и 40 % до 05.11 следующего года; без суммы к уплате — нет строк", () => {
  const own = annualObligation(2026, "100001")!;
  assert.deepEqual(own.instalments.map((row, index) => [row.dueOn, row.minor, own.labels[index]]), [
    ["2027-06-30", "60000", "Модель 100 за 2026 · первый платёж (60 %)"],
    ["2027-11-05", "40001", "Модель 100 за 2026 · второй платёж (40 %)"],
  ]);
  assert.equal(annualObligation(2026, "-5000"), null);
  assert.equal(annualObligation(2026, null), null);
});

const op = (date: string, minor: string, category: string | null, extra: Partial<BudgetOperation> = {}): BudgetOperation =>
  ({ account: "bbva", id: `${date}:${minor}:${category}`, date, minor, currency: "EUR", region: "ES", sphere: "personal", category, ...extra });
const november = [
  op("2026-11-03", "-30000", "groceries"), op("2026-11-12", "-17000", "groceries"), op("2026-11-14", "2000", "groceries"),
  op("2026-11-05", "-5000", "cafe"), op("2026-11-06", "-10000", "business-costs", { sphere: "business" }),
  op("2026-11-07", "300000", "income-clients", { sphere: "business" }), op("2026-11-08", "-50000", null, { sphere: "transfer" }),
  op("2026-11-09", "-100000", "groceries", { region: "RU", currency: "RUB", account: "tb" }),
  op("2026-11-09", "-700", "groceries", { currency: "USD" }),
];
const limits = [
  { region: "ES" as const, currency: "EUR", category: "groceries", from: "2026-10", minor: "60000" },
  { region: "ES" as const, currency: "EUR", category: "groceries", from: "2026-12", minor: "70000" },
];

test("бюджет: лимит 600 €, факт 450 € (возврат 20 € уменьшает) на 15-е → остаток 150 €, ожидалось 300 €, перерасход темпа 150 €", () => {
  const view = budgetMonth({ month: "2026-11", today: "2026-11-15", categories, operations: november, limits,
    mandatory: mandatoryMonth({ month: "2026-11", today: "2026-11-15", categories, recurring: [], taxes: [], credits: [] }), mandatoryRefs: new Set() });
  const es = view.ES;
  assert.deepEqual([es.day, es.days], [15, 30]);
  assert.deepEqual(es.categories.map(row => [row.category, row.limitMinor, row.factMinor, row.leftMinor, row.expectedToDateMinor, row.paceOverMinor, row.over]), [
    ["groceries", "60000", "45000", "15000", "30000", "15000", false],
  ]);
  assert.deepEqual(es.outsidePlan, { minor: "5000", rows: [{ category: "cafe", minor: "5000" }] });
  assert.deepEqual(es.autonomo, { minor: "10000", count: 1 });
  assert.deepEqual(es.income, { actualMinor: "300000", expectedMinor: "0" });
  // Free: 3 000 income − 600 limit − 50 outside − 100 autónomo (the reviewer's formula, 2026-12-04).
  assert.deepEqual([es.budgetMinor, es.spentMinor, es.freeMinor], ["60000", "50000", "225000"]);
  // Russia in roubles, apart; dollars are outside the budget.
  assert.deepEqual(view.RU.outsidePlan, { minor: "100000", rows: [{ category: "groceries", minor: "100000" }] });
  assert.equal(view.RU.currency, "RUB");
});

test("лимит с декабря не меняет ноябрь; снятый лимит — категория вне плана", () => {
  assert.equal(limitFor(limits, "ES", "EUR", "groceries", "2026-11"), "60000");
  assert.equal(limitFor(limits, "ES", "EUR", "groceries", "2026-12"), "70000");
  assert.equal(limitFor(limits, "ES", "EUR", "groceries", "2026-09"), null);
  assert.equal(limitFor([...limits, { region: "ES", currency: "EUR", category: "groceries", from: "2027-01", minor: null }], "ES", "EUR", "groceries", "2027-02"), null);
});

test("«Предложить лимиты»: 512, 430, 498 € за три полных месяца → 480 €; рубли — до 1 000 ₽; операции обязательных не входят", () => {
  const rows = [
    op("2026-09-10", "-51200", "groceries"), op("2026-10-10", "-43000", "groceries"), op("2026-11-10", "-49800", "groceries"),
    op("2026-12-01", "-99999", "groceries"), op("2026-08-01", "-99999", "groceries"),
    op("2026-11-10", "-120000", "rent", { id: "rent-nov" }),
    op("2026-10-10", "-123400", "cafe", { region: "RU", currency: "RUB", account: "tb" }),
  ];
  const proposals = proposeLimits({ month: "2026-12", operations: rows, categories, mandatoryRefs: new Set([JSON.stringify(["bbva", "rent-nov"])]) });
  assert.deepEqual(proposals, {
    ES: [{ category: "groceries", averageMinor: "48000", minor: "48000" }],
    RU: [{ category: "cafe", averageMinor: "41133", minor: "100000" }],
  });
});

test("проба 4–5: «Без категории» — сумма и число операций; всего потрачено = обязательные оплачены + лимиты + вне плана", () => {
  const rows = [...november, op("2026-11-20", "-3000", null, { id: "u1" }), op("2026-11-21", "-4000", null, { id: "u2" }),
    op("2026-11-22", "1000", null, { id: "u3" })];
  const mandatory = mandatoryMonth({ month: "2026-11", today: "2026-11-15", categories, recurring: [{ ...social, nextDate: "2026-12-01",
    operations: [{ account: "bbva", id: "s11", date: "2026-11-01", minor: "-8856" }] }], taxes: [], credits: [] });
  const view = budgetMonth({ month: "2026-11", today: "2026-11-15", categories, operations: rows, limits, mandatory, mandatoryRefs: new Set() });
  // A credit without a category is income, not a refund: two debits make «Без категории».
  assert.deepEqual(view.ES.uncategorized, { minor: "7000", count: 2 });
  assert.deepEqual([view.ES.spentMinor, view.ES.mandatory.paidMinor, view.ES.totalSpentMinor], ["57000", "8856", "65856"]);
});

test("проба 4: доля трат без категории за три месяца предложения — лимиты занижены", () => {
  const rows = [op("2026-09-10", "-30000", "groceries"), op("2026-10-10", "-10000", null, { id: "n1" }), op("2026-11-10", "-10000", null, { id: "n2" }),
    op("2026-11-11", "-500000", null, { id: "n3", region: "RU", currency: "RUB", account: "tb" })];
  assert.deepEqual(uncategorizedShare({ month: "2026-12", operations: rows, categories, mandatoryRefs: new Set() }), { ES: 40, RU: 100 });
});
