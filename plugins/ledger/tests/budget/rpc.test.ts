import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { sessionRefusedMessage } from "../../src/adapters/bb/access/session-refusal.ts";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import type { CashflowView } from "../../src/core/cashflow/contract.ts";
import { setup } from "../server/fixture.ts";

const esAccount = {
  bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" },
};
const ruAccount = {
  bank: "Т-Банк", holder: "Синтетический Держатель", country: "RU", purpose: "personal", kind: "current", currencies: ["RUB"],
  requisites: { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
    inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" },
};
const esWallet = { bank: "Наличные EUR", country: "ES", purpose: "personal", kind: "cash", currencies: ["EUR"] };
const ruWallet = { bank: "Наличные RUB", country: "RU", purpose: "personal", kind: "cash", currencies: ["RUB"] };
type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
type Preview = { token: string; spentMinor: string; inMinor: string; outMinor: string; opening: boolean; pending: number;
  previous: { on: string; minor: string } | null };

async function profile(t: TestContext, now = "2026-12-03T10:00:00Z") {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const { bb, rpc, unlock, post } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  const { id: es } = await call<{ id: string }>("accounts.create", esAccount);
  const { id: ru } = await call<{ id: string }>("accounts.create", ruAccount);
  const db = bb.storage.database();
  const changes = () => Number((db.prepare("SELECT total_changes() AS changes").get() as { changes: number }).changes);
  return { call, rpc, post, token, db, changes, es, ru };
}

async function csv(call: Call, id: string, lines: string[]) {
  const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
}
const count = async (call: Call, wallet: string, on: string, minor: string, extra: object = {}) => {
  const preview = await call<Preview>("accounts.previewCashCount", { wallet, on, minor });
  return { preview, apply: () => call<{ operations: number; spentMinor: string }>("accounts.applyCashCount",
    { wallet, on, minor, confirmation: preview.token, lines: [], ...extra }) };
};
type Summary = { regions: { region: string; currencies: { currency: string; expenses: { category: string | null; minor: string }[] }[] }[] };
const expenses = async (call: Call, month: string, region: string) => (await call<Summary>("personal.summary", { month }))
  .regions.find(row => row.region === region)!.currencies.map(row => [row.currency, row.expenses.map(item => [item.category, item.minor])]);

test("кошелёк EUR: 300 € на 01.11, снятие 200 € (перевод, не расход), 120 € на 30.11 → потрачено 380 €; разнесение и повтор", async t => {
  const { call, changes, es } = await profile(t);
  const wallet = await call<{ id: string; kind: string }>("accounts.create", esWallet);
  assert.equal(wallet.kind, "cash");
  await assert.rejects(call("accounts.create", { ...esWallet, bank: "Ещё наличные" }), { code: "conflict", message: "Кошелёк EUR в этой стране уже есть." });
  await assert.rejects(call("accounts.previewImport", { id: wallet.id, format: "csv", content: "id,date,amount,currency,description\nx,2026-11-01,-1.00,EUR,x\n" }),
    { code: "invalid", message: "Кошелёк наличных ведётся сверкой остатка: выписка в него не загружается." });
  await csv(call, es, ["atm1,2026-11-10,-200.00,EUR,Retirada de efectivo · Cajero BBVA", "m1,2026-11-12,-30.00,EUR,Mercadona"]);

  const opening = await count(call, wallet.id, "2026-11-01", "30000");
  assert.deepEqual([opening.preview.opening, opening.preview.spentMinor], [true, "0"]);
  assert.equal((await opening.apply()).operations, 0);

  const { suggestions } = await call<{ suggestions: { operation: { id: string; accountTitle: string }; wallet: string; kind: string }[] }>("accounts.cashSuggestions");
  assert.deepEqual(suggestions.map(row => [row.operation.id, row.wallet, row.kind]), [["atm1", wallet.id, "withdrawal"]]);
  // Not yet confirmed: the count warns about it.
  assert.equal((await call<Preview>("accounts.previewCashCount", { wallet: wallet.id, on: "2026-11-30", minor: "12000" })).pending, 1);
  const confirmed = await call<{ created: boolean; to: { account: string } }>("accounts.confirmCash", { operation: { account: es, id: "atm1" }, wallet: wallet.id });
  assert.deepEqual([confirmed.created, confirmed.to.account], [true, wallet.id]);
  assert.equal((await call<{ created: boolean }>("accounts.confirmCash", { operation: { account: es, id: "atm1" }, wallet: wallet.id })).created, false);
  const { rows } = await call<{ rows: { account: string; id: string; sphere: string }[] }>("personal.operations");
  assert.deepEqual(rows.filter(row => row.sphere === "transfer").map(row => row.account === es ? row.id : "wallet").sort(), ["atm1", "wallet"]);

  const november = await count(call, wallet.id, "2026-11-30", "12000");
  assert.deepEqual([november.preview.previous, november.preview.inMinor, november.preview.outMinor, november.preview.spentMinor, november.preview.pending],
    [{ on: "2026-11-01", minor: "30000" }, "20000", "0", "38000", 0]);
  // Until the count the withdrawn 200 € stay spent in cash («потрачено, не разнесено», review 2 Н-1).
  const before = await expenses(call, "2026-11", "ES");
  assert.deepEqual(before, [["EUR", [["cash", "20000"], [null, "3000"]]]]);
  await assert.rejects(call("accounts.applyCashCount", { wallet: wallet.id, on: "2026-11-30", minor: "12000", confirmation: november.preview.token,
    lines: [{ category: "groceries", minor: "25000" }] }), { code: "invalid", message: "Сумма строк 250,00 не равна потраченному 380,00." });
  const lines = [{ category: "groceries", minor: "25000" }, { category: "cafe", minor: "13000" }];
  const applied = await call<{ operations: number; spentMinor: string }>("accounts.applyCashCount", { wallet: wallet.id, on: "2026-11-30", minor: "12000",
    confirmation: november.preview.token, lines });
  assert.deepEqual([applied.operations, applied.spentMinor], [2, "38000"]);
  assert.deepEqual(await expenses(call, "2026-11", "ES"), [["EUR", [["groceries", "25000"], ["cafe", "13000"], [null, "3000"]]]]);

  const written = changes();
  const repeat = await call<{ operations: number }>("accounts.applyCashCount", { wallet: wallet.id, on: "2026-11-30", minor: "12000",
    confirmation: november.preview.token, lines });
  assert.equal(repeat.operations, 2);
  assert.equal(changes(), written);
  assert.deepEqual(await expenses(call, "2026-11", "ES"), [["EUR", [["groceries", "25000"], ["cafe", "13000"], [null, "3000"]]]]);

  const month = await call<BudgetMonthView>("budget.month", { month: "2026-11" });
  assert.deepEqual(month.ES.cash.wallets, [{ id: wallet.id, title: "Наличные EUR", currency: "EUR", minor: "12000", on: "2026-11-30",
    shortMinor: "0", shortSince: null, staleOn: null }]);
  assert.deepEqual(month.ES.outsidePlan.rows, [{ category: "groceries", minor: "25000" }, { category: "cafe", minor: "13000" }, { category: null, minor: "3000" }]);
  assert.deepEqual(month.ES.cash.suggestions, []);
  const cashflow = await call<CashflowView>("cashflow.view");
  assert.deepEqual(cashflow.spain.lines.filter(row => row.account === wallet.id).map(row => [row.title, row.minor, row.on]),
    [["Наличные EUR", "12000", "2026-11-30"]]);
  const history = await call<{ counts: { on: string; spentMinor: string }[] }>("accounts.cashCounts", { wallet: wallet.id });
  assert.deepEqual(history.counts.map(row => [row.on, row.spentMinor]), [["2026-11-01", "0"], ["2026-11-30", "38000"]]);
});

test("наличные: отрицательная разница — поступление с пояснением; кошелёк RUB — в блоке России, рубли и евро не складываются", async t => {
  const { call, es, ru } = await profile(t);
  const euros = await call<{ id: string }>("accounts.create", esWallet);
  const roubles = await call<{ id: string }>("accounts.create", ruWallet);
  await (await count(call, euros.id, "2026-11-01", "10000")).apply();
  const more = await count(call, euros.id, "2026-11-20", "15000");
  assert.equal(more.preview.spentMinor, "-5000");
  await assert.rejects(more.apply(), { code: "invalid", message: "Остаток больше ожидаемого: поясните, откуда поступили наличные." });
  const received = await call<{ operations: number; explanation: string }>("accounts.applyCashCount", { wallet: euros.id, on: "2026-11-20", minor: "15000",
    confirmation: more.preview.token, lines: [], explanation: "Вернули долг наличными" });
  assert.deepEqual([received.operations, received.explanation], [1, "Вернули долг наличными"]);

  await csv(call, ru, ["b1,2026-11-05,-5000.00,RUB,Снятие наличных · Банкомат"]);
  await csv(call, es, ["e1,2026-11-06,-50.00,EUR,Cajero"]);
  await (await count(call, roubles.id, "2026-11-01", "1000000")).apply();
  await call("accounts.confirmCash", { operation: { account: ru, id: "b1" }, wallet: roubles.id });
  await assert.rejects(call("accounts.confirmCash", { operation: { account: es, id: "e1" }, wallet: roubles.id }), { code: "invalid" });
  const rub = await count(call, roubles.id, "2026-11-30", "1200000");
  assert.equal(rub.preview.spentMinor, "300000");
  await call("accounts.applyCashCount", { wallet: roubles.id, on: "2026-11-30", minor: "1200000", confirmation: rub.preview.token,
    lines: [{ category: "groceries", minor: "300000" }] });
  const month = await call<BudgetMonthView>("budget.month", { month: "2026-11" });
  assert.deepEqual(month.RU.cash.wallets.map(row => [row.title, row.minor, row.currency]), [["Наличные RUB", "1200000", "RUB"]]);
  assert.deepEqual(month.ES.cash.wallets.map(row => [row.title, row.minor]), [["Наличные EUR", "15000"]]);
  assert.deepEqual(month.RU.outsidePlan, { minor: "300000", rows: [{ category: "groceries", minor: "300000" }] });
  // The unconfirmed «Cajero» stays a debit of the bank account: spending until the owner calls it cash.
  assert.deepEqual(month.ES.outsidePlan, { minor: "5000", rows: [{ category: null, minor: "5000" }] });
  assert.equal(month.ES.cash.suggestions.length, 1);
  await call("accounts.dismissCash", { operation: { account: es, id: "e1" } });
  assert.equal((await call<BudgetMonthView>("budget.month", { month: "2026-11" })).ES.cash.suggestions.length, 0);
  const cashflow = await call<CashflowView>("cashflow.view");
  assert.deepEqual(cashflow.russia.totals.map(row => row.currency), ["RUB"]);
  assert.deepEqual(cashflow.spain.totals.map(row => row.currency), ["EUR"]);
});

test("бюджет: предложение 480 € без сохранения, лимиты по версиям, обязательная аренда; чтения ничего не пишут; без сеанса — отказ", async t => {
  const { call, rpc, post, token, changes, es } = await profile(t, "2026-12-15T10:00:00Z");
  await csv(call, es, [
    "g9,2026-09-10,-512.00,EUR,Mercadona", "g10,2026-10-10,-430.00,EUR,Mercadona", "g11,2026-11-10,-498.00,EUR,Mercadona",
    "g12,2026-12-03,-450.00,EUR,Mercadona", "r12,2026-12-04,20.00,EUR,Mercadona devolución", "b12,2026-12-05,-100.00,EUR,Synthetic hosting",
  ]);
  await call("personal.label", { operations: ["g9", "g10", "g11", "g12", "r12"].map(id => ({ account: es, id })), category: "groceries" });
  await call("personal.label", { operations: [{ account: es, id: "b12" }], sphere: "business" });
  const rentCategory = "0d6f3c2a-5b1e-4f7a-9c3d-2e1f0a9b8c7d";
  await call("personal.createCategory", { id: rentCategory, name: "Аренда жилья", type: "expense" });
  await call("subscriptions.create", { id: "5f0c7a51-8a39-4c71-9d0b-3b7b4f3f9a10", title: "Аренда", minor: "120000", currency: "EUR", region: "ES",
    period: "month", nextDate: "2026-12-28", sphere: "personal", category: rentCategory, minMinor: "115000", maxMinor: "140000" });

  // Warm the labels once: reads of the budget write nothing after that.
  await call("budget.month", { month: "2026-12" });
  const quiet = changes();
  const proposal = await call<{ rows: { category: string; averageMinor: string; minor: string }[]; months: string[] }>("budget.proposeLimits",
    { month: "2026-12", region: "ES" });
  assert.deepEqual(proposal.rows, [{ category: "groceries", averageMinor: "48000", minor: "48000" }]);
  assert.deepEqual(proposal.months, ["2026-09", "2026-10", "2026-11"]);
  assert.deepEqual((await call<{ rows: unknown[] }>("budget.limitHistory", { region: "ES" })).rows, []);
  await call("budget.month", { month: "2026-11" });
  await call("accounts.cashSuggestions");
  assert.equal(changes(), quiet);

  assert.deepEqual(await call("budget.saveLimits", { region: "ES", from: "2026-11", limits: [{ category: "groceries", minor: "60000" }] }), { changed: 1 });
  assert.deepEqual(await call("budget.saveLimits", { region: "ES", from: "2026-11", limits: [{ category: "groceries", minor: "60000" }] }), { changed: 0 });
  assert.deepEqual(await call("budget.saveLimits", { region: "ES", from: "2026-12", limits: [{ category: "groceries", minor: "70000" }] }), { changed: 1 });
  await assert.rejects(call("budget.saveLimits", { region: "ES", from: "2026-12", limits: [{ category: "income-salary", minor: "1000" }] }),
    { code: "invalid", message: "Лимит ставится только категории расхода." });

  const november = await call<BudgetMonthView>("budget.month", { month: "2026-11" });
  assert.deepEqual(november.ES.categories.map(row => [row.category, row.limitMinor, row.factMinor, row.expectedToDateMinor]), [["groceries", "60000", "49800", "60000"]]);
  const december = await call<BudgetMonthView>("budget.month", { month: "2026-12" });
  const es12 = december.ES;
  assert.deepEqual([es12.day, es12.days], [15, 31]);
  assert.deepEqual(es12.categories.map(row => [row.category, row.limitMinor, row.limitFrom, row.factMinor, row.leftMinor, row.expectedToDateMinor, row.paceOverMinor]),
    [["groceries", "70000", "2026-12", "43000", "27000", "33870", "9130"]]);
  assert.deepEqual(es12.autonomo, { minor: "10000", count: 1 });
  assert.deepEqual(es12.mandatory.rows.map(row => [row.date, row.title, row.minor, row.minMinor, row.maxMinor, row.status, row.source]),
    [["2026-12-28", "Аренда", "120000", "115000", "140000", "expected", "category"]]);
  assert.deepEqual([es12.mandatory.totalMinor, es12.mandatory.paidMinor, es12.mandatory.leftMinor], ["120000", "0", "120000"]);
  const rent = es12.mandatory.rows[0].subscriptionId!;
  assert.deepEqual(await call("budget.setMandatory", { subscriptionId: rent, mandatory: false }), { subscriptionId: rent, mandatory: false, changed: true });
  assert.deepEqual((await call<BudgetMonthView>("budget.month", { month: "2026-12" })).ES.mandatory.rows, []);
  assert.deepEqual(await call("budget.setMandatory", { subscriptionId: rent, mandatory: false }), { subscriptionId: rent, mandatory: false, changed: false });
  assert.deepEqual((await call<{ rows: { from: string; minor: string }[] }>("budget.limitHistory", { region: "ES" })).rows.map(row => [row.from, row.minor]),
    [["2026-11", "60000"], ["2026-12", "70000"]]);

  await post("/owner/revoke", token);
  await assert.rejects(rpc("budget.month", { token, month: "2026-12" }), { code: "forbidden", message: sessionRefusedMessage });
  await assert.rejects(rpc("accounts.previewCashCount", { token, wallet: es, on: "2026-12-01", minor: "0" }), { code: "forbidden", message: sessionRefusedMessage });
});
