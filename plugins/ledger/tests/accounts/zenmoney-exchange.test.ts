// Small slice 16.1: the live case of 09.12.2026. One ZenMoney transfer between two mapped accounts — 90 000,00 RUB off a
// Russian card, 980,00 EUR onto a personal account in Spain the same day — is a currency exchange, not a transfer. The sync
// does not confirm a pair a side of which is «обмен» before the confirmation (by the owner, a rule, later a deal), nor a
// pair in two currencies on accounts of two countries («рубли ушли, евро пришли»), labelled or not. A conversion inside one
// country (EUR ↔ USD in Spain) is confirmed as before (`zenmoney-batch.test.ts`). Synthetic data only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { tx } from "../zenmoney/fake.ts";
import { zenmoneyServer } from "../zenmoney/server-fixture.ts";

type Key = { account: string; id: string };
type Transfers = { suggested: { from: Key; to: Key }[]; decided: unknown[] };
type Budget = Record<"ES" | "RU", { exchange: { currency: string; outMinor: string; inMinor: string; count: number } }>;

async function exchange(t: TestContext, payee: string) {
  // A second stand of one test finds the clock already mocked: set it again.
  try {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T10:00:00Z") });
  } catch {
    t.mock.timers.setTime(Date.parse("2026-12-09T10:00:00Z"));
  }
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  env.zm.transaction({ id: tx("1"), date: "2026-11-20", outcome: 90000, outcomeAccount: "zm-tb", outcomeInstrument: 2,
    income: 980, incomeAccount: "zm-bbva", incomeInstrument: 3, payee });
  await env.call("zenmoney.sync");
  return env;
}
const map = async (env: Awaited<ReturnType<typeof exchange>>) => {
  await env.call("zenmoney.map", { zmAccount: "zm-tb", account: env.accounts.tbank });
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
};
const sides = (env: Awaited<ReturnType<typeof exchange>>) => [{ account: env.accounts.tbank, id: `zm:${tx("1")}:out` }, { account: env.accounts.bbva, id: `zm:${tx("1")}:in` }];
const exchangeOf = async (env: Awaited<ReturnType<typeof exchange>>) => {
  const budget = await env.call<Budget>("budget.month", { month: "2026-11" });
  return [budget.RU.exchange, budget.ES.exchange];
};
const both = [{ currency: "RUB", outMinor: "9000000", inMinor: "0", count: 1 }, { currency: "EUR", outMinor: "0", inMinor: "98000", count: 1 }];

test("обмен 90 000,00 RUB → 980,00 EUR одной операцией ZenMoney, размеченный владельцем как «обмен»: синхронизация не подтверждает, обмен месяца на месте", async t => {
  const env = await exchange(t, "Обмен у Ивана");
  await map(env);
  await env.call("personal.label", { operations: sides(env), sphere: "exchange" });
  assert.deepEqual(await exchangeOf(env), both);
  assert.equal((await env.call<{ transfers?: number }>("zenmoney.sync")).transfers, 0);
  assert.deepEqual((await env.call<Transfers>("accounts.transfers")).suggested.map(row => [row.from.id, row.to.id]), [[`zm:${tx("1")}:out`, `zm:${tx("1")}:in`]]);
  assert.deepEqual(await exchangeOf(env), both);
});

test("тот же обмен, размеченный правилом владельца: синхронизация не подтверждает", async t => {
  const env = await exchange(t, "Обмен у Ивана");
  const rule = randomUUID();
  await env.call("personal.createRule", { id: rule, match: { kind: "contains", text: "Обмен у Ивана" }, action: { sphere: "exchange" } });
  await map(env);
  const shown = await env.call<{ token: string }>("personal.previewRule", { id: rule });
  await env.call("personal.applyRule", { id: rule, confirmation: shown.token });
  assert.deepEqual(await exchangeOf(env), both);
  assert.equal((await env.call<{ transfers?: number }>("zenmoney.sync")).transfers, 0);
  assert.equal((await env.call<Transfers>("accounts.transfers")).suggested.length, 1);
  assert.deepEqual(await exchangeOf(env), both);
});

test("тот же обмен без разметки: разные валюты на счетах разных стран — обмен по определению, синхронизация не подтверждает", async t => {
  const env = await exchange(t, "");
  await map(env);
  assert.equal((await env.call<{ transfers?: number }>("zenmoney.sync")).transfers, 0);
  assert.deepEqual((await env.call<Transfers>("accounts.transfers")).suggested.map(row => [row.from.id, row.to.id]), [[`zm:${tx("1")}:out`, `zm:${tx("1")}:in`]]);
  // The account card says why the sync left it (review 2 of small slice 16, a reason known cheaply).
  const card = await env.call<{ transfers: { held?: string }[] }>("accounts.get", { id: env.accounts.bbva });
  assert.deepEqual(card.transfers.map(row => row.held), ["Обмен: разные валюты на счетах разных стран — решите сами."]);
});

// The property «what the sync confirms = the owner's singles» on a history with such a pair: the sync confirms the
// transfers and passes the exchange by; the owner's singles of what it confirmed give the same table and answers.
test("история с обменом среди переводов: автоматика подтверждает переводы, обмен пропускает; равна одиночным тех же пар", async t => {
  const stand = async () => {
    const env = await exchange(t, "");
    for (const [n, date, amount] of [["2", "2026-11-05", 100], ["3", "2026-11-06", 40]] as const) {
      env.zm.transaction({ id: tx(n), date, income: amount, outcome: amount, incomeAccount: "zm-rev-eur", outcomeAccount: "zm-bbva",
        incomeInstrument: 3, outcomeInstrument: 3 });
    }
    await env.call("zenmoney.sync");
    await map(env);
    await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
    return env;
  };
  // Fix 1 of the current-balance task: the accounts the sync made in each stand (none here since cash is never made), by bank.
  const made = (env: Awaited<ReturnType<typeof exchange>>) => env.db.prepare(`SELECT DISTINCT j.account AS id, json_extract(a.body, '$.bank') AS bank
    FROM ledger_owner_account_journal j JOIN ledger_owner_accounts a ON a.id=j.account WHERE j.actor_id='zenmoney:auto'`).all() as { id: string; bank: string }[];
  const named = (env: Awaited<ReturnType<typeof exchange>>, value: unknown) => made(env).reduce((all, row) => all.replaceAll(row.id, `ZM:${row.bank}`), JSON.stringify(value))
    .replaceAll(env.accounts.bbva, "BBVA").replaceAll(env.accounts.revolut, "REVOLUT").replaceAll(env.accounts.tbank, "TBANK").replaceAll(",\"automatic\":true", "");
  const answers = async (env: Awaited<ReturnType<typeof exchange>>) => {
    const out = [named(env, env.db.prepare("SELECT from_account, from_id, to_account, to_id, state, manual, at FROM ledger_account_transfers ORDER BY from_id").all().map(row => ({ ...row })))];
    for (const [method, input] of [["accounts.transfers", {}], ["budget.month", { month: "2026-11" }], ["forecast.view", {}]] as const) out.push(named(env, await env.call(method, input)));
    return out;
  };
  const auto = await stand();
  assert.equal((await auto.call<{ transfers?: number }>("zenmoney.sync")).transfers, 2);
  const listed = await auto.call<{ suggested: { from: Key }[]; decided: { from: Key; to: Key }[] }>("accounts.transfers");
  assert.deepEqual(listed.suggested.map(row => row.from.id), [`zm:${tx("1")}:out`]);
  const expected = await answers(auto);
  const single = await stand();
  for (const pair of listed.decided) {
    const swap = (key: Key) => ({ id: key.id, account: key.account === auto.accounts.bbva ? single.accounts.bbva : single.accounts.revolut });
    await single.call("accounts.confirmTransfer", { from: swap(pair.from), to: swap(pair.to) });
  }
  assert.deepEqual(await answers(single), expected);
});

// Item 1 alone: a pair inside one country (euros to dollars on accounts in Spain) is confirmed unless a side is «обмен».
test("внутри одной страны: EUR → USD, размеченный владельцем «обмен», — не подтверждается; без разметки — подтверждается", async t => {
  const env = await exchange(t, "");
  env.zm.transaction({ id: tx("7"), date: "2026-11-21", outcome: 100, outcomeAccount: "zm-rev-eur", outcomeInstrument: 3,
    income: 110, incomeAccount: "zm-rev-usd", incomeInstrument: 1 });
  env.zm.transaction({ id: tx("8"), date: "2026-11-22", outcome: 50, outcomeAccount: "zm-rev-eur", outcomeInstrument: 3,
    income: 55, incomeAccount: "zm-rev-usd", incomeInstrument: 1 });
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
  await env.call("zenmoney.map", { zmAccount: "zm-rev-usd", account: env.accounts.revolut });
  await env.call("personal.label", { operations: [{ account: env.accounts.revolut, id: `zm:${tx("7")}:out` }], sphere: "exchange" });
  assert.equal((await env.call<{ transfers?: number }>("zenmoney.sync")).transfers, 1);
  assert.deepEqual((await env.call<Transfers>("accounts.transfers")).suggested.map(row => row.from.id), [`zm:${tx("7")}:out`]);
});
