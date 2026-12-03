import assert from "node:assert/strict";
import { test } from "node:test";
import { categoryList, signAllows } from "../../src/core/personal/categories.ts";
import { effectiveLabel } from "../../src/core/personal/label.ts";
import { checkRule, firstMatch, RuleError } from "../../src/core/personal/rules.ts";
import { monthSummary } from "../../src/core/personal/summary.ts";

const op = (minor: string, description = "Синтетика", account = "personal") =>
  ({ account, id: "x", date: "2026-11-05", minor, currency: "EUR", description });

test("умолчания: перевод, оплата клиента, зарплата, трата личной карты", () => {
  const base = { owner: null, rule: null, transfer: false, clientPayment: false, salary: false };
  assert.deepEqual(effectiveLabel({ ...base, minor: "-10000", purpose: "personal", transfer: true }),
    { sphere: "transfer", category: null, reason: null, source: "transfer" });
  assert.deepEqual(effectiveLabel({ ...base, minor: "717500", purpose: "personal", clientPayment: true }),
    { sphere: "business", category: "income-clients", reason: null, source: "default" });
  assert.deepEqual(effectiveLabel({ ...base, minor: "8000000", purpose: "employment", salary: true }),
    { sphere: "employment", category: "income-salary", reason: null, source: "default" });
  assert.deepEqual(effectiveLabel({ ...base, minor: "-1250", purpose: "personal" }),
    { sphere: "personal", category: null, reason: null, source: "default" });
  assert.deepEqual(effectiveLabel({ ...base, minor: "-1250", purpose: "business" }),
    { sphere: "business", category: null, reason: null, source: "default" });
  // notSalary adds nothing: an incoming operation of the employment account stays personal and uncategorized.
  assert.deepEqual(effectiveLabel({ ...base, minor: "50000", purpose: "employment" }),
    { sphere: "personal", category: null, reason: null, source: "default" });
});

test("разметка владельца главнее правила и умолчания, но не перевода", () => {
  const rule = { sphere: null, category: "groceries", ruleId: "r1" };
  const base = { transfer: false, clientPayment: false, salary: false, purpose: "personal" as const, minor: "-4250" };
  assert.deepEqual(effectiveLabel({ ...base, owner: null, rule }),
    { sphere: "personal", category: "groceries", reason: null, source: "rule" });
  assert.deepEqual(effectiveLabel({ ...base, owner: { sphere: "business" }, rule }),
    { sphere: "business", category: "groceries", reason: null, source: "owner" });
  assert.deepEqual(effectiveLabel({ ...base, owner: { category: null }, rule }),
    { sphere: "personal", category: null, reason: null, source: "owner" });
  assert.deepEqual(effectiveLabel({ ...base, owner: { sphere: "excluded", reason: "Ошибка банка" }, rule: null }),
    { sphere: "excluded", category: null, reason: "Ошибка банка", source: "owner" });
  assert.deepEqual(effectiveLabel({ ...base, transfer: true, owner: { sphere: "business", category: "groceries" }, rule }),
    { sphere: "transfer", category: null, reason: null, source: "transfer" });
});

test("категории: стартовый набор, переименование, скрытие, свои; знак против типа", () => {
  const list = categoryList([
    { id: "groceries", name: "Еда дома", hidden: false },
    { id: "cash", hidden: true },
    { id: "3f0e8a52-5b7e-4d0e-9c1f-111111111111", name: "Кошка", type: "expense", hidden: false },
  ]);
  assert.equal(list.length, 27);
  assert.deepEqual(list.find(row => row.id === "groceries"), { id: "groceries", name: "Еда дома", type: "expense", hidden: false, builtin: true });
  assert.equal(list.find(row => row.id === "cash")?.hidden, true);
  assert.deepEqual(list.at(-1), { id: "3f0e8a52-5b7e-4d0e-9c1f-111111111111", name: "Кошка", type: "expense", hidden: false, builtin: false });
  assert.deepEqual(list.filter(row => row.type === "income").map(row => row.name),
    ["Зарплата", "Оплаты клиентов", "Возмещения и компенсации", "Кешбэк и проценты", "Возвраты", "Прочие доходы"]);
  assert.equal(signAllows("income", "-100"), false);
  assert.equal(signAllows("income", "100"), true);
  assert.equal(signAllows("expense", "100"), true);
  assert.equal(signAllows("expense", "-100"), true);
});

test("правила: подстрока без учёта регистра, счёт, знак, сумма; первое подходящее побеждает", () => {
  const rules = [
    checkRule({ id: "big", match: { kind: "contains", text: "mercadona" }, minMinor: "10000", action: { category: "home" } }),
    checkRule({ id: "m", match: { kind: "contains", text: "MERCADONA" }, sign: "debit", action: { category: "groceries" } }),
    checkRule({ id: "re", match: { kind: "regex", text: "^uber\\s+trip" }, account: "personal", action: { category: "transport", sphere: "business" } }),
    checkRule({ id: "salary", match: { kind: "contains", text: "mercadona" }, action: { category: "income-other" } }),
  ];
  const categories = categoryList([]);
  assert.equal(firstMatch(rules, op("-4250", "Compra MERCADONA Sintesis"), categories)?.id, "m");
  assert.equal(firstMatch(rules, op("-12000", "compra mercadona"), categories)?.id, "big");
  // A refund of a purchase: no debit rule, the income rule takes it.
  assert.equal(firstMatch(rules, op("4250", "Devolución Mercadona"), categories)?.id, "salary");
  assert.equal(firstMatch(rules, op("-900", "UBER  trip Madrid"), categories)?.id, "re");
  assert.equal(firstMatch(rules, op("-900", "UBER trip Madrid", "other"), categories), null);
  // An income category never takes a debit.
  assert.equal(firstMatch([rules[3]], op("-4250", "mercadona"), categories), null);
});

test("злое регулярное выражение отклоняется при сохранении", () => {
  for (const text of ["(a+)+$", "(a*)*b", "(a|ab)*c", "(.*a){12}", "(\\w+\\s?)+$", "(a)\\1", "(?=a)a", "(?<!a)b", "[", "a".repeat(201)]) {
    assert.throws(() => checkRule({ id: "evil", match: { kind: "regex", text }, action: { category: "groceries" } }), RuleError, text);
  }
  assert.throws(() => checkRule({ id: "none", match: { kind: "contains", text: "x" }, action: {} }), RuleError);
  assert.throws(() => checkRule({ id: "t", match: { kind: "contains", text: "x" }, action: { sphere: "transfer" } }), RuleError);
  // A safe expression still matches quickly on a long description.
  const safe = checkRule({ id: "ok", match: { kind: "regex", text: "a+b" }, action: { category: "groceries" } });
  const started = Date.now();
  assert.equal(firstMatch([safe], op("-1", "a".repeat(50_000)), categoryList([])), null);
  assert.ok(Date.now() - started < 200);
});

test("итоги месяца: валюты раздельно, переводы и excluded не входят, возврат уменьшает траты категории", () => {
  const categories = categoryList([]);
  const row = (date: string, minor: string, currency: string, country: string, sphere: string, category: string | null) =>
    ({ date, minor, currency, country, sphere, category }) as const;
  const summary = monthSummary("2026-11", categories, [
    row("2026-11-03", "-4250", "EUR", "ES", "personal", "groceries"),
    row("2026-11-04", "1250", "EUR", "ES", "personal", "groceries"),
    row("2026-11-05", "-2000", "EUR", "ES", "personal", null),
    row("2026-11-06", "-100000", "EUR", "ES", "transfer", null),
    row("2026-11-07", "-50000", "EUR", "ES", "excluded", null),
    row("2026-11-08", "717500", "EUR", "ES", "business", "income-clients"),
    row("2026-11-09", "-3000", "EUR", "ES", "business", "business-costs"),
    row("2026-11-10", "-1500", "USD", "LT", "personal", "travel"),
    row("2026-11-11", "-150000", "RUB", "RU", "personal", "groceries"),
    row("2026-11-12", "8000000", "RUB", "RU", "employment", "income-salary"),
    row("2026-10-03", "-1000", "EUR", "ES", "personal", "groceries"),
    row("2026-09-03", "-2000", "EUR", "ES", "personal", "groceries"),
    row("2026-08-03", "-3001", "EUR", "ES", "personal", "groceries"),
  ]);
  const eur = summary.regions[0].currencies.find(row => row.currency === "EUR")!;
  assert.deepEqual(summary.regions.map(region => [region.region, region.currencies.map(row => row.currency)]),
    [["ES", ["EUR", "USD"]], ["RU", ["RUB"]]]);
  assert.deepEqual({ income: eur.incomeMinor, expenses: eur.expensesMinor, net: eur.netMinor },
    { income: "717500", expenses: "8000", net: "709500" });
  assert.deepEqual(eur.expenses.map(row => [row.category, row.minor, row.sharePercent]),
    [["business-costs", "3000", 37.5], ["groceries", "3000", 37.5], [null, "2000", 25]]);
  assert.deepEqual(eur.spheres, [
    { sphere: "personal", incomeMinor: "0", expensesMinor: "5000", netMinor: "-5000" },
    { sphere: "business", incomeMinor: "717500", expensesMinor: "3000", netMinor: "714500" },
  ]);
  assert.deepEqual(eur.previous, { incomeMinor: "0", expensesMinor: "1000" });
  assert.deepEqual(eur.average, { incomeMinor: "0", expensesMinor: "2000" });
  const rub = summary.regions[1].currencies[0];
  assert.deepEqual([rub.incomeMinor, rub.expensesMinor, rub.netMinor], ["8000000", "150000", "7850000"]);
});
