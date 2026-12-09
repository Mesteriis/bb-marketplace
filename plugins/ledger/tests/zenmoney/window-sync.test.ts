// Small slice 13, item 2, through the server: a purchase ZenMoney dates two days before the bank's posting is linked to
// the statement row, not created a second time; a statement row already linked is not taken by another operation.
// Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tx } from "./fake.ts";
import { zenmoneyServer } from "./server-fixture.ts";

const base = { income: 0, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3 };
type Counts = { created: number; linked: number; decisions: number };

test("проба, класс 3, через сервер: перевод со счёта «checking» — сторона через 2 дня связывается; две стороны одной суммы на двух счетах берут каждая свою строку", async t => {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
  const load = async (id: string, line: string) => {
    const content = ["id,date,amount,currency,description", line].join("\n");
    const plan = await env.call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
    await env.call("accounts.applyImport", { id, format: "csv", content, confirmation: plan.token });
  };
  // Revolut («checking» in ZenMoney) pays the top-up by card: the bank posts it two days later; BBVA receives it that day.
  await load(env.accounts.revolut, "c1,2026-11-07,-20.00,EUR,Pago con tarjeta · Top-up");
  await load(env.accounts.bbva, "b1,2026-11-05,20.00,EUR,Recarga · Top-up");
  env.zm.transaction({ ...base, id: tx("9"), date: "2026-11-05", income: 20, outcome: 20, outcomeAccount: "zm-rev-eur", incomeAccount: "zm-bbva",
    comment: "Google Pay Top-Up" });
  const counts = await env.call<Counts>("zenmoney.sync");
  // Was: a question for the «out» side — a transfer paired 0…+1 day only (and «ccard» only up to +7).
  assert.deepEqual([counts.created, counts.linked, counts.decisions], [0, 2, 0]);
  assert.deepEqual([env.operations(env.accounts.revolut).map(row => row.id), env.operations(env.accounts.bbva).map(row => row.id)], [["c1"], ["b1"]]);
});

test("проводка через 2 дня — связь; уже связанная строка выписки второй раз не берётся", async t => {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  const content = ["id,date,amount,currency,description", "r1,2026-11-05,-12.50,EUR,MERCADONA SINTESIS · Pago con tarjeta"].join("\n");
  const plan = await env.call<{ token: string }>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content });
  await env.call("accounts.applyImport", { id: env.accounts.bbva, format: "csv", content, confirmation: plan.token });
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 12.5, payee: "Mercadona" });
  const first = await env.call<Counts>("zenmoney.sync");
  // Was: created 1 — a second operation beside the statement row (a double expense).
  assert.deepEqual([first.created, first.linked, first.decisions], [0, 1, 0]);
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), ["r1"]);
  // Another equal purchase the next week: the linked row is not taken again.
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-11-06", outcome: 12.5, payee: "Mercadona" });
  const second = await env.call<Counts>("zenmoney.sync");
  assert.deepEqual([second.created, second.linked, second.decisions], [1, 0, 0]);
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), ["r1", `zm:${tx("2")}`]);
});
