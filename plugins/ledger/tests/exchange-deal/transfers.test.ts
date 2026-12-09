// Small slice 18, turn 3: the exchange deal at the border with small slice 16 (the sync confirms a ZenMoney transfer
// between mapped accounts by itself). The live case of 09.12.2026: ZenMoney wrote a real exchange as one transfer —
// 90 000,00 RUB from the Russian account to 980,00 EUR on the Spanish one —, both sides «обмен» by rules. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tx } from "../zenmoney/fake.ts";
import { zenmoneyServer } from "../zenmoney/server-fixture.ts";

type Key = { account: string; id: string };
type Transfers = { suggested: { from: Key; to: Key }[]; decided: { from: Key; to: Key; state: string; automatic?: true }[] };
const exchange = (from: string, to: string, n: string, date: string) => ({ id: tx(n), date, outcome: 90000, outcomeAccount: from, outcomeInstrument: 2,
  income: 980, incomeAccount: to, incomeInstrument: 3, comment: "Синтетический Знакомый" });

async function stand(t: Parameters<typeof zenmoneyServer>[0]) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20T10:00:00Z") });
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-tb", account: env.accounts.tbank });
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  // The owner's rules: both sides of this exchange are «обмен».
  await env.call("personal.createRule", { id: "2b1d7f3e-6a4c-4e8b-9f1a-0c2d3e4f5a61", match: { kind: "contains", text: "Синтетический Знакомый" },
    account: env.accounts.tbank, sign: "debit", action: { sphere: "exchange" } });
  await env.call("personal.createRule", { id: "3c2e8a4f-7b5d-4f9c-8a2b-1d3e4f5a6b72", match: { kind: "contains", text: "Синтетический Знакомый" },
    account: env.accounts.bbva, sign: "credit", action: { sphere: "exchange" } });
  const totals = async () => { const view = await env.call<any>("personal.exchangeDeals", { month: "2026-12" });
    return [view.month.RU.outMinor, view.month.ES.inMinor]; };
  const spheres = async () => (await env.call<any>("personal.operations", { month: "2026-12" })).rows.map((row: any) => [row.account === env.accounts.tbank ? "RU" : "ES", row.sphere])
    .sort((a: string[], b: string[]) => a[0]!.localeCompare(b[0]!));
  const transfers = () => env.call<Transfers>("accounts.transfers");
  return { env, totals, spheres, transfers };
}

test("живой случай после среза 16.1: синхронизация оставляет обмен ZenMoney предложенным — стороны «обмен», обмен месяца на месте; сделка оформляется сразу, пара больше не предлагается", async t => {
  const { env, totals, spheres, transfers } = await stand(t);
  env.zm.transaction(exchange("zm-tb", "zm-bbva", "1", "2026-12-05"));
  await env.call("zenmoney.sync");
  const debit = { account: env.accounts.tbank, id: String(env.operations(env.accounts.tbank)[0]!.id) };
  const credit = { account: env.accounts.bbva, id: String(env.operations(env.accounts.bbva)[0]!.id) };
  // Was (91f52578, before 16.1): confirmed automatically, both sides «перевод», the month's exchange 0 / 0.
  assert.deepEqual((await transfers()).decided, []);
  assert.deepEqual((await transfers()).suggested.map(row => [row.from.id, row.to.id]), [[debit.id, credit.id]]);
  assert.deepEqual(await spheres(), [["ES", "exchange"], ["RU", "exchange"]]);
  // «ушло 90 000,00 RUB, пришло 980,00 EUR».
  assert.deepEqual(await totals(), ["9000000", "98000"]);
  // «Оформить обмен» at once: the transfer's credit is offered, the pair goes into one deal.
  assert.deepEqual((await env.call<any>("personal.exchangeCandidates", { debit })).items.map((row: any) => [row.id, row.minor, row.currency]),
    [[credit.id, "98000", "EUR"]]);
  const deal = await env.call<any>("personal.createExchangeDeal", { debits: [debit], credits: [credit], expected: [] });
  assert.deepEqual([deal.rate, deal.state], ["91,84", "closed"]);
  assert.deepEqual((await transfers()).suggested, []);
  await env.call("zenmoney.sync");
  assert.deepEqual((await transfers()).decided, []);
  assert.deepEqual(await spheres(), [["ES", "exchange"], ["RU", "exchange"]]);
  assert.deepEqual(await totals(), ["9000000", "98000"]);
});

test("стык со срезом 16.1: сфера «обмен» только от сделки (закрывающая операция без метки и правила, закрыта ответом владельца) держит автоподтверждение перевода одной валюты", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20T10:00:00Z") });
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  const load = async (id: string, line: string) => {
    const content = ["id,date,amount,currency,description", line].join("\n");
    const plan = await env.call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
    await env.call("accounts.applyImport", { id, format: "csv", content, confirmation: plan.token });
  };
  // The deal: roubles out (a statement row marked by the owner), 980,00 € expected on BBVA. No rule on the euro side.
  await load(env.accounts.tbank, "r1,2026-12-05,-90000.00,RUB,Перевод · Синтетический Знакомый");
  await env.call("personal.label", { operations: [{ account: env.accounts.tbank, id: "r1" }], sphere: "exchange" });
  const deal = await env.call<any>("personal.createExchangeDeal", { debits: [{ account: env.accounts.tbank, id: "r1" }], credits: [],
    expected: [{ account: env.accounts.bbva, minor: "98000" }] });
  // BBVA's statement: 980,00 € with no label and no rule — the owner's question; «Это оно» closes it.
  await load(env.accounts.bbva, "s1,2026-12-06,980.00,EUR,Transferencia recibida");
  const expected = (await env.call<any>("personal.exchangeDeals", { month: "2026-12" })).deals[0].questions[0].expected;
  await env.call("personal.closeExpected", { deal: deal.id, expected, operation: { account: env.accounts.bbva, id: "s1" } });
  // Its «обмен» is the deal's alone.
  const row = (await env.call<any>("personal.operations", { account: env.accounts.bbva })).rows[0];
  assert.deepEqual([row.id, row.sphere, row.source, row.ruleId], ["s1", "exchange", "exchange", null]);
  // ZenMoney: 980,00 € from Revolut to BBVA — one currency, equal sums, linked to s1: a transfer the sync would confirm.
  env.zm.transaction({ id: tx("3"), date: "2026-12-06", outcome: 980, outcomeAccount: "zm-rev-eur", outcomeInstrument: 3,
    income: 980, incomeAccount: "zm-bbva", incomeInstrument: 3, comment: "Synthetic Spouse" });
  await env.call("zenmoney.sync");
  assert.deepEqual(env.operations(env.accounts.bbva).map(item => item.id), ["s1"]);
  // The deal's «обмен» holds: the pair is neither confirmed nor proposed; the deal and the month stay.
  const transfers = await env.call<Transfers>("accounts.transfers");
  assert.deepEqual([transfers.decided, transfers.suggested], [[], []]);
  const view = await env.call<any>("personal.exchangeDeals", { month: "2026-12" });
  assert.deepEqual([view.deals[0].state, view.month.RU.outMinor, view.month.ES.inMinor, view.month.ES.expectedMinor], ["closed", "9000000", "98000", "0"]);
});

test("ход 3: сделка оформлена по строкам выписки, потом ZenMoney приносит тот же обмен переводом — синхронизация не подтверждает его переводом, сделка и итоги прежние", async t => {
  const { env, totals, spheres, transfers } = await stand(t);
  const load = async (id: string, line: string) => {
    const content = ["id,date,amount,currency,description", line].join("\n");
    const plan = await env.call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
    await env.call("accounts.applyImport", { id, format: "csv", content, confirmation: plan.token });
  };
  await load(env.accounts.tbank, "r1,2026-12-05,-90000.00,RUB,Перевод · Синтетический Знакомый");
  await load(env.accounts.bbva, "s1,2026-12-05,980.00,EUR,Transferencia · Synthetic Friend");
  await env.call("personal.label", { operations: [{ account: env.accounts.bbva, id: "s1" }], sphere: "exchange" });
  await env.call("personal.createExchangeDeal", { debits: [{ account: env.accounts.tbank, id: "r1" }], credits: [{ account: env.accounts.bbva, id: "s1" }], expected: [] });
  env.zm.transaction(exchange("zm-tb", "zm-bbva", "2", "2026-12-05"));
  const counts = await env.call<{ created: number; linked: number }>("zenmoney.sync");
  // ZenMoney's two sides link to the statement rows; the pair it knows is the deal's: not suggested, not confirmed.
  assert.deepEqual([counts.created, counts.linked], [0, 2]);
  assert.deepEqual(await transfers(), { suggested: [], decided: [] });
  assert.deepEqual(await spheres(), [["ES", "exchange"], ["RU", "exchange"]]);
  assert.deepEqual(await totals(), ["9000000", "98000"]);
  // Nor does a link by hand take a side of the deal as a transfer.
  await assert.rejects(env.call("accounts.linkTransfer", { from: { account: env.accounts.tbank, id: "r1" }, to: { account: env.accounts.bbva, id: "s1" } }),
    { code: "conflict", message: "Операция в сделке обмена: сначала отмените сделку." });
});
