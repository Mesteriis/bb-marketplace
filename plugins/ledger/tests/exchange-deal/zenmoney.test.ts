// Small slice 18, item 8: the exchange deal and ZenMoney. The debit comes from ZenMoney first (its text — the payee), the
// deal is made, then the bank's statement of that account brings the same row: the deal and the sphere stay, the exchange
// counts once. The credit side: an expected credit closed by a statement row, then the same operation comes from ZenMoney
// (the account mapped later): no second closing, nothing counted twice. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tx } from "../zenmoney/fake.ts";
import { zenmoneyServer } from "../zenmoney/server-fixture.ts";

const base = { income: 0, outcome: 0, incomeInstrument: 3, outcomeInstrument: 3 };
type Counts = { created: number; linked: number; decisions: number };

async function stand(t: Parameters<typeof zenmoneyServer>[0]) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20T10:00:00Z") });
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  const load = async (id: string, lines: string[]) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n");
    const plan = await env.call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
    await env.call("accounts.applyImport", { id, format: "csv", content, confirmation: plan.token });
  };
  const deals = () => env.call<any>("personal.exchangeDeals", { month: "2026-12" });
  const totals = async () => { const view = await deals(); return (["ES", "RU"] as const).map(region =>
    [region, view.month[region].outMinor, view.month[region].inMinor, view.month[region].expectedMinor]); };
  const sphereOf = async (account: string) => (await env.call<any>("personal.operations", { account })).rows.map((row: any) => [row.id, row.sphere]);
  return { env, load, deals, totals, sphereOf };
}

test("п. 8: списание сначала из ZenMoney (текст — получатель), сделка, потом выписка Т-Банка с той же строкой — сделка и сфера на месте, обмен один раз", async t => {
  const { env, load, deals, totals, sphereOf } = await stand(t);
  await env.call("zenmoney.map", { zmAccount: "zm-tb", account: env.accounts.tbank });
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-12-10", outcome: 150000, outcomeAccount: "zm-tb", incomeAccount: "zm-tb",
    outcomeInstrument: 2, incomeInstrument: 2, payee: "Синтетический Знакомый" });
  assert.deepEqual((await env.call<Counts>("zenmoney.sync")).created, 1);
  const debit = { account: env.accounts.tbank, id: `zm:${tx("1")}` };
  await load(env.accounts.revolut, ["e1,2026-12-11,830.00,EUR,Transfer from SYNTHETIC FRIEND"]);
  await env.call("personal.label", { operations: [debit, { account: env.accounts.revolut, id: "e1" }], sphere: "exchange" });
  const deal = await env.call<any>("personal.createExchangeDeal", { debits: [debit], credits: [{ account: env.accounts.revolut, id: "e1" }],
    expected: [{ account: env.accounts.bbva, minor: "83000" }] });
  assert.equal(deal.rate, "90,36");
  // The bank's statement of the account, with the same row in the bank's words.
  await load(env.accounts.tbank, ["t1,2026-12-10,-150000.00,RUB,Перевод по номеру телефона +7 *** ** 00"]);
  assert.deepEqual(env.operations(env.accounts.tbank).map(row => row.id), [`zm:${tx("1")}`]);
  assert.deepEqual(await sphereOf(env.accounts.tbank), [[`zm:${tx("1")}`, "exchange"]]);
  const view = await deals();
  assert.deepEqual([view.deals.length, view.deals[0].debits.map((row: any) => row.id), view.deals[0].state], [1, [`zm:${tx("1")}`], "expected"]);
  assert.deepEqual(await totals(), [["ES", "0", "83000", "83000"], ["RU", "15000000", "0", "0"]]);
});

test("п. 8, сторона поступления: ожидаемое закрыто строкой выписки, потом та же операция из ZenMoney (счёт привязан позже) — без второго закрытия и двойного счёта", async t => {
  const { env, load, deals, totals, sphereOf } = await stand(t);
  await load(env.accounts.tbank, ["r1,2026-12-10,-150000.00,RUB,Перевод по номеру телефона · Синтетический Знакомый"]);
  await load(env.accounts.revolut, ["e1,2026-12-11,830.00,EUR,Transfer from SYNTHETIC FRIEND"]);
  await env.call("personal.label", { operations: [{ account: env.accounts.tbank, id: "r1" }, { account: env.accounts.revolut, id: "e1" }], sphere: "exchange" });
  await env.call("personal.createExchangeDeal", { debits: [{ account: env.accounts.tbank, id: "r1" }], credits: [{ account: env.accounts.revolut, id: "e1" }],
    expected: [{ account: env.accounts.bbva, minor: "83000" }] });
  await load(env.accounts.bbva, ["s1,2026-12-13,830.00,EUR,Internal transfer to contract 0000000"]);
  // No «обмен» on the row before the deal: the owner's question, and «Это оно» closes it (review 1, item 1).
  const waiting = (await deals()).deals[0];
  assert.deepEqual(waiting.questions.map((row: any) => [row.reason, row.candidates.map((c: any) => c.id)]), [["one", ["s1"]]]);
  await env.call("personal.closeExpected", { deal: waiting.id, expected: waiting.questions[0].expected, operation: { account: env.accounts.bbva, id: "s1" } });
  assert.equal((await deals()).deals[0].state, "closed");
  const closed = JSON.stringify(await deals());
  // ZenMoney's account of BBVA mapped later: its copy of the operation links to the statement row.
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-12-13", income: 830, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva",
    payee: "Synthetic Spouse" });
  const counts = await env.call<Counts>("zenmoney.sync");
  // ZenMoney's text («Synthetic Spouse») is not the statement's: it asks whether this is the same operation (as without a
  // deal — the case below); nothing is created meanwhile.
  assert.deepEqual([counts.created, counts.linked, counts.decisions], [0, 0, 1]);
  const decisions = (await env.call<any>("zenmoney.view")).decisions;
  assert.deepEqual(decisions.map((row: any) => [row.kind, row.planned.minor, row.candidates.map((c: any) => c.id)]), [["duplicate", "83000", ["s1"]]]);
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), ["s1"]);
  assert.equal(JSON.stringify(await deals()), closed);
  // The owner: the same operation.
  await env.call("zenmoney.resolve", { key: tx("2"), action: "link", candidate: "s1" });
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), ["s1"]);
  assert.deepEqual(await sphereOf(env.accounts.bbva), [["s1", "exchange"]]);
  assert.equal(JSON.stringify(await deals()), closed);
  assert.deepEqual(await totals(), [["ES", "0", "166000", "0"], ["RU", "15000000", "0", "0"]]);
  // The journal: one closing.
  assert.equal(Number(env.db.prepare("SELECT count(*) AS n FROM ledger_personal_journal WHERE action='exchange.close'").get()!.n), 1);
});

test("п. 8, контроль: без сделки та же копия ZenMoney так же спрашивает «тот же ли это платёж» — вопрос не от сделки", async t => {
  const { env, load } = await stand(t);
  await load(env.accounts.bbva, ["s1,2026-12-13,830.00,EUR,Internal transfer to contract 0000000"]);
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-12-13", income: 830, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva",
    payee: "Synthetic Spouse" });
  const counts = await env.call<Counts>("zenmoney.sync");
  assert.deepEqual([counts.created, counts.linked, counts.decisions], [0, 0, 1]);
});
