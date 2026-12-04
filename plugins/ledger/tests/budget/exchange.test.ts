import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import { setup } from "../server/fixture.ts";

// The owner's answer: cash deposits are his own savings and euros got for roubles through an acquaintance (roubles sent
// from the Russian account, euros back in cash or to Revolut). Neither income nor spending. Synthetic names only.
const ruAccount = {
  bank: "Т-Банк", holder: "Синтетический Держатель", country: "RU", purpose: "personal", kind: "current", currencies: ["RUB"],
  requisites: { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
    inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" },
};
const revolut = { bank: "Revolut", holder: "Synthetic Holder", country: "LT", purpose: "personal", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "LT601010012345678901", bic: "REVOLT21XXX" } };
const bbva = { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } };
type Call = <T = unknown>(method: string, input?: object) => Promise<T>;

async function profile(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  const load = async (id: string, lines: string[]) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
    const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
    await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  };
  return { call, load };
}
const month = async (call: Call) => await call<BudgetMonthView>("budget.month", { month: "2026-11" });
const figures = (view: BudgetMonthView) => (["ES", "RU"] as const).map(region =>
  [region, view[region].income.actualMinor, view[region].spentMinor, view[region].exchange.outMinor, view[region].exchange.inMinor]);

test("обмен: 100 000 ₽ знакомому и 1 050 € на Revolut — доходы и траты обоих регионов не меняются; связь показывает курс 95,24", async t => {
  const { call, load } = await profile(t);
  const ru = await call<{ id: string }>("accounts.create", ruAccount);
  const lt = await call<{ id: string }>("accounts.create", revolut);
  await load(ru.id, ["r1,2026-11-10,-100000.00,RUB,Перевод по номеру телефона · Синтетический Знакомый", "r2,2026-11-12,-500.00,RUB,Синтетическая аптека"]);
  await load(lt.id, ["e1,2026-11-11,1050.00,EUR,Transfer from SYNTHETIC FRIEND", "e2,2026-11-13,-20.00,EUR,Synthetic cafe"]);
  // Unmarked, the roubles look spent and the euros look earned.
  assert.deepEqual(figures(await month(call)), [["ES", "105000", "2000", "0", "0"], ["RU", "0", "10050000", "0", "0"]]);

  await assert.rejects(call("personal.linkExchange", { from: { account: ru.id, id: "r1" }, to: { account: lt.id, id: "e1" } }),
    { code: "conflict", message: "Сначала отметьте обе операции как «Обмен валюты»." });
  await call("personal.label", { operations: [{ account: ru.id, id: "r1" }, { account: lt.id, id: "e1" }], sphere: "exchange" });
  const marked = await month(call);
  assert.deepEqual(figures(marked), [["ES", "0", "2000", "0", "105000"], ["RU", "0", "50000", "10000000", "0"]]);
  assert.deepEqual(marked.exchangePairs, []);
  // The month's totals of «Личные финансы» do not see it either.
  const summary = await call<{ regions: { region: string; currencies: { currency: string; incomeMinor: string; expensesMinor: string }[] }[] }>(
    "personal.summary", { month: "2026-11" });
  assert.deepEqual(summary.regions.map(region => [region.region, region.currencies.map(row => [row.currency, row.incomeMinor, row.expensesMinor])]),
    [["ES", [["EUR", "0", "2000"]]], ["RU", [["RUB", "0", "50000"]]]]);

  const pair = await call<{ rate: string }>("personal.linkExchange", { from: { account: ru.id, id: "r1" }, to: { account: lt.id, id: "e1" } });
  assert.equal(pair.rate, "95,24");
  const linked = await month(call);
  assert.deepEqual(linked.exchangePairs.map(row => [row.from.id, row.to.id, row.rate]), [["r1", "e1", "95,24"]]);
  assert.deepEqual(figures(linked), figures(marked));
  assert.deepEqual(await call("personal.unlinkExchange", { from: { account: ru.id, id: "r1" }, to: { account: lt.id, id: "e1" } }), { changed: true });
});

test("обмен по правилу: переводы этому получателю — обмен, с предпросмотром «Применить к прошлым»", async t => {
  const { call, load } = await profile(t);
  const ru = await call<{ id: string }>("accounts.create", ruAccount);
  await load(ru.id, ["r1,2026-10-10,-50000.00,RUB,Перевод по номеру телефона · Синтетический Знакомый",
    "r2,2026-11-10,-100000.00,RUB,Перевод по номеру телефона · Синтетический Знакомый", "r3,2026-11-12,-500.00,RUB,Синтетическая аптека"]);
  const id = "8e3b8b50-4b3c-4cad-9e4f-3a2b1c0d9e8f";
  await call("personal.createRule", { id, match: { kind: "contains", text: "Синтетический Знакомый" }, account: ru.id, sign: "debit",
    action: { sphere: "exchange" } });
  const preview = await call<{ count: number; token: string }>("personal.previewRule", { id });
  assert.equal(preview.count, 2);
  assert.deepEqual(await call("personal.applyRule", { id, confirmation: preview.token }), { ruleId: id, changed: 2 });
  assert.deepEqual(figures(await month(call)), [["ES", "0", "0", "0", "0"], ["RU", "0", "50000", "10000000", "0"]]);
});

test("кошелёк: накопления 100 € при заведении; внесение 400 € — нехватка 300 €, по умолчанию не доход; источник «обмен валюты»", async t => {
  const { call, load } = await profile(t);
  const es = await call<{ id: string }>("accounts.create", bbva);
  const wallet = await call<{ id: string }>("accounts.create", { bank: "Наличные EUR", country: "ES", purpose: "personal", kind: "cash", currencies: ["EUR"] });
  const opening = await call<{ token: string }>("accounts.previewCashCount", { wallet: wallet.id, on: "2026-11-01", minor: "10000" });
  const saved = await call<{ explanation: string | null; opening: boolean }>("accounts.applyCashCount", { wallet: wallet.id, on: "2026-11-01",
    minor: "10000", confirmation: opening.token, lines: [], explanation: "Накопления наличными" });
  assert.deepEqual([saved.opening, saved.explanation], [true, "Накопления наличными"]);
  await load(es.id, ["d1,2026-11-05,400.00,EUR,Ingreso en efectivo · Bbva oficina 0182-0001"]);
  await call("accounts.confirmCash", { operation: { account: es.id, id: "d1" } });
  const before = await month(call);
  assert.deepEqual(before.ES.cash.wallets.map(row => [row.minor, row.shortMinor, row.shortSince]), [["10000", "30000", "2026-11-05"]]);
  // «Не знаю»: no source yet — nothing became income.
  assert.deepEqual(figures(before), [["ES", "0", "0", "0", "0"], ["RU", "0", "0", "0", "0"]]);
  await call("accounts.addCashSource", { id: "9f4c9c61-5c4d-4dbe-8f5a-4b3c2d1e0f9a", wallet: wallet.id, on: "2026-11-05", minor: "30000", kind: "exchange" });
  const after = await month(call);
  assert.deepEqual(after.ES.cash.wallets.map(row => [row.shortMinor, row.shortSince]), [["0", null]]);
  assert.deepEqual(figures(after), [["ES", "0", "0", "0", "30000"], ["RU", "0", "0", "0", "0"]]);
});

test("ревью 2 Н-4/Н-5: снятие отметки «Обмен» разрывает пару; внесение наличных до решения — не доход", async t => {
  const { call, load } = await profile(t);
  const ru = await call<{ id: string }>("accounts.create", ruAccount);
  const lt = await call<{ id: string }>("accounts.create", revolut);
  const es = await call<{ id: string }>("accounts.create", bbva);
  await load(ru.id, ["r1,2026-11-10,-100000.00,RUB,Перевод по номеру телефона · Синтетический Знакомый"]);
  await load(lt.id, ["e1,2026-11-11,1050.00,EUR,Transfer from SYNTHETIC FRIEND"]);
  await load(es.id, ["d1,2026-11-12,400.00,EUR,Ingreso en efectivo · Bbva oficina 0182-0001"]);
  // «Ingreso en efectivo» waits for the owner's word: neither income nor spending until then.
  assert.deepEqual(figures(await month(call)), [["ES", "105000", "0", "0", "0"], ["RU", "0", "10000000", "0", "0"]]);
  await call("personal.label", { operations: [{ account: ru.id, id: "r1" }, { account: lt.id, id: "e1" }], sphere: "exchange" });
  await call("personal.linkExchange", { from: { account: ru.id, id: "r1" }, to: { account: lt.id, id: "e1" } });
  assert.equal((await month(call)).exchangePairs.length, 1);
  await call("personal.label", { operations: [{ account: lt.id, id: "e1" }], clear: true });
  const broken = await month(call);
  assert.deepEqual(broken.exchangePairs, []);
  assert.deepEqual(figures(broken), [["ES", "105000", "0", "0", "0"], ["RU", "0", "0", "10000000", "0"]]);
  // Marked again, the pair can be linked again.
  await call("personal.label", { operations: [{ account: lt.id, id: "e1" }], sphere: "exchange" });
  assert.equal((await call<{ rate: string }>("personal.linkExchange", { from: { account: ru.id, id: "r1" }, to: { account: lt.id, id: "e1" } })).rate, "95,24");
});
