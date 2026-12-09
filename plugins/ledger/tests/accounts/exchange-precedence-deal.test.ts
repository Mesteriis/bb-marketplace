// Small slice 16.2 at the border with small slice 18 (the exchange deal), after the merge with 2d431b07: a side of a
// confirmed transfer the owner labelled «обмен» is an exchange in the sphere (16.2), but no deal takes it — not offered,
// not accepted, not closing an expected credit; the deal's own «обмен» on an operation does not depend on 16.2's order.
// Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tx } from "../zenmoney/fake.ts";
import { zenmoneyServer } from "../zenmoney/server-fixture.ts";

async function stand(t: Parameters<typeof zenmoneyServer>[0], into: "usd" | "bbva" = "usd") {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T10:00:00Z") });
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  // A ZenMoney transfer the sync confirms: EUR → USD inside Revolut, or 110,00 EUR from Revolut to BBVA.
  env.zm.transaction(into === "usd"
    ? { id: tx("7"), date: "2026-11-21", outcome: 100, outcomeAccount: "zm-rev-eur", outcomeInstrument: 3, income: 110, incomeAccount: "zm-rev-usd", incomeInstrument: 1 }
    : { id: tx("7"), date: "2026-11-21", outcome: 110, outcomeAccount: "zm-rev-eur", outcomeInstrument: 3, income: 110, incomeAccount: "zm-bbva", incomeInstrument: 3 });
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
  await env.call("zenmoney.map", into === "usd" ? { zmAccount: "zm-rev-usd", account: env.accounts.revolut } : { zmAccount: "zm-bbva", account: env.accounts.bbva });
  assert.equal((await env.call<{ transfers?: number }>("zenmoney.sync")).transfers, 1);
  const side = { account: into === "usd" ? env.accounts.revolut : env.accounts.bbva, id: `zm:${tx("7")}:in` };
  await env.call("personal.label", { operations: [side], sphere: "exchange" });
  // Roubles out of the Russian account the same day, «обмен» by the owner.
  const load = async (id: string, line: string) => {
    const content = ["id,date,amount,currency,description", line].join("\n");
    const plan = await env.call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
    await env.call("accounts.applyImport", { id, format: "csv", content, confirmation: plan.token });
  };
  await load(env.accounts.tbank, "r1,2026-11-21,-9000.00,RUB,Перевод · Синтетический Знакомый");
  const debit = { account: env.accounts.tbank, id: "r1" };
  await env.call("personal.label", { operations: [debit], sphere: "exchange" });
  const sphereOf = async (key: { account: string; id: string }) => (await env.call<any>("personal.operations", { account: key.account })).rows
    .find((row: any) => row.id === key.id);
  return { env, side, debit, load, sphereOf };
}

test("стык со сделкой: сторона подтверждённого перевода с меткой «обмен» — обмен, но в сделку не предлагается и не принимается", async t => {
  const { env, side, debit, sphereOf } = await stand(t);
  assert.deepEqual([(await sphereOf(side)).sphere, (await sphereOf(side)).source], ["exchange", "owner"]);
  assert.deepEqual((await env.call<any>("personal.exchangeCandidates", { debit })).items, []);
  await assert.rejects(env.call("personal.createExchangeDeal", { debits: [debit], credits: [side], expected: [] }),
    { message: "Сторона перевода между своими счетами в сделку не берётся." });
  assert.equal((await env.call<{ transfers: unknown; decided: { state: string }[] }>("accounts.transfers")).decided[0]!.state, "confirmed");
});

test("стык со сделкой: ожидаемое поступление сделки не закрывается стороной подтверждённого перевода; обмен от сделки на своей операции — сфера сделки", async t => {
  const { env, side, debit, load, sphereOf } = await stand(t, "bbva");
  assert.equal((await sphereOf(side)).sphere, "exchange");
  // A second euro account with statements only (no ZenMoney).
  const caixa = (await env.call<{ id: string }>("accounts.create", { bank: "CaixaBank", holder: "Синтетический Владелец", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES6621000418401234567891", bic: "CAIXESBBXXX" } })).id;
  // The deal expects 110,00 EUR on BBVA — the transfer's credit has that sum, day and currency, not taken — and 50,00 EUR on CaixaBank.
  const deal = await env.call<any>("personal.createExchangeDeal", { debits: [debit], credits: [],
    expected: [{ account: env.accounts.bbva, minor: "11000" }, { account: caixa, minor: "5000" }] });
  await env.call("zenmoney.sync");
  const credits = async () => (await env.call<any>("personal.exchangeDeals", { month: "2026-11" })).deals.find((row: any) => row.id === deal.id).credits;
  assert.deepEqual((await credits()).map((row: any) => [row.kind, row.minor]), [["expected", "11000"], ["expected", "5000"]]);
  // A statement credit with no label closes CaixaBank's by the owner's word: «обмен» of the deal, whatever 16.2 says of transfers.
  await load(caixa, "c1,2026-11-22,50.00,EUR,Transferencia recibida");
  const waiting = (await credits()).find((row: any) => row.account === caixa).id;
  await env.call("personal.closeExpected", { deal: deal.id, expected: waiting, operation: { account: caixa, id: "c1" } });
  const closed = await sphereOf({ account: caixa, id: "c1" });
  assert.deepEqual([closed.sphere, closed.source], ["exchange", "exchange"]);
  assert.deepEqual((await credits()).map((row: any) => row.kind), ["expected", "operation"]);
  assert.equal((await sphereOf(side)).source, "owner");
});
