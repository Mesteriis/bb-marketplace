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

test("ход 3, живой случай: синхронизация до сделки подтверждает обмен как перевод — стороны «перевод», обмен месяца 0; сделка и кандидаты его не берут (срез 16.1 сменит: пара останется предложенной)", async t => {
  const { env, totals, spheres, transfers } = await stand(t);
  env.zm.transaction(exchange("zm-tb", "zm-bbva", "1", "2026-12-05"));
  await env.call("zenmoney.sync");
  const debit = { account: env.accounts.tbank, id: `zm:${tx("1")}:out` };
  const ids = env.operations(env.accounts.tbank).map(row => row.id);
  assert.equal(ids.length, 1);
  debit.id = String(ids[0]);
  const credit = { account: env.accounts.bbva, id: String(env.operations(env.accounts.bbva)[0]!.id) };
  // Today (main 91f52578, before 16.1): confirmed automatically; the sides are a transfer, the month's exchange is gone.
  assert.deepEqual((await transfers()).decided.map(row => [row.state, row.automatic ?? false]), [["confirmed", true]]);
  assert.deepEqual(await spheres(), [["ES", "transfer"], ["RU", "transfer"]]);
  assert.deepEqual(await totals(), ["0", "0"]);
  // A side of a confirmed transfer is no credit of a deal, and no deal takes it.
  assert.deepEqual((await env.call<any>("personal.exchangeCandidates", { debit })).items, []);
  await assert.rejects(env.call("personal.createExchangeDeal", { debits: [debit], credits: [credit], expected: [] }),
    { code: "conflict", message: "Сначала отметьте операции сделки как «Обмен валюты»." });

  // The owner returns the pair to the proposals (as the coordinator did live): the rules' «обмен» is back.
  await env.call("accounts.returnTransfer", { from: debit, to: credit });
  assert.deepEqual(await spheres(), [["ES", "exchange"], ["RU", "exchange"]]);
  assert.equal((await transfers()).suggested.length, 1);
  // «Оформить обмен» offers the transfer's credit and takes the pair into one deal.
  assert.deepEqual((await env.call<any>("personal.exchangeCandidates", { debit })).items.map((row: any) => [row.id, row.minor, row.currency]),
    [[credit.id, "98000", "EUR"]]);
  const deal = await env.call<any>("personal.createExchangeDeal", { debits: [debit], credits: [credit], expected: [] });
  assert.deepEqual([deal.rate, deal.state], ["91,84", "closed"]);
  // The deal's sides are no transfer to suggest, and the next sync confirms nothing.
  assert.deepEqual((await transfers()).suggested, []);
  await env.call("zenmoney.sync");
  assert.deepEqual((await transfers()).decided, []);
  assert.deepEqual(await spheres(), [["ES", "exchange"], ["RU", "exchange"]]);
  assert.deepEqual(await totals(), ["9000000", "98000"]);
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
