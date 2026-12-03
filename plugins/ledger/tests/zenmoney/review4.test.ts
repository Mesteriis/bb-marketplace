// Review 4 of 8c15c98d: the reviewer's experiments as literals.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tx } from "./fake.ts";
import { zenmoneyServer } from "./server-fixture.ts";

type View = { decisions: { key: string; kind: string; candidates: { id: string }[] }[] };
const base = { income: 0, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3 };

async function waiting(t: import("node:test").TestContext) {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 4.2, payee: "Café" });
  await env.call("zenmoney.sync");
  const content = ["id,date,amount,currency,description", "s1,2026-11-03,-4.20,EUR,CAFE UNO", "s2,2026-11-04,-4.20,EUR,CAFE DOS"].join("\n");
  const plan = await env.call<{ counts: unknown; token: string }>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content });
  assert.deepEqual(plan.counts, { insert: 0, same: 0, conflict: 0, pending: 2 });
  await env.call("accounts.applyImport", { id: env.accounts.bbva, format: "csv", content, confirmation: plan.token });
  return env;
}

test("1: перенос сопоставления с операциями, пока строки ждут решения, — отказ «сначала решите»; решение работает", async t => {
  const env = await waiting(t);
  const preview = await env.call<{ movable: number; kept: number; waiting: number; token: string }>("zenmoney.previewMove",
    { zmAccount: "zm-bbva", account: env.accounts.revolut });
  assert.deepEqual([preview.movable, preview.kept, preview.waiting], [1, 0, 1]);
  await assert.rejects(env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.revolut, move: preview.token }),
    /Сначала решите «Требует решения» по 1 операции этого счёта/u);
  assert.deepEqual(env.operations(env.accounts.revolut), []);
  await env.call("zenmoney.resolve", { key: tx("1"), action: "link", candidate: "s1" });
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), [`zm:${tx("1")}`, "s2"]);
  // Decided: now it moves.
  const next = await env.call<{ movable: number; kept: number; waiting: number; token: string }>("zenmoney.previewMove",
    { zmAccount: "zm-bbva", account: env.accounts.revolut });
  assert.deepEqual([next.movable, next.kept, next.waiting], [0, 1, 0]);
});

test("4: правка в ZenMoney, совпавшая с ждущей строкой, — пара без лишнего вопроса", async t => {
  const env = await waiting(t);
  env.zm.change("transaction", tx("1"), { date: "2026-11-04", payee: "Cafe Dos" });
  await env.call("zenmoney.sync");
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions, []);
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => [row.id, row.date]), [["s1", "2026-11-03"], [`zm:${tx("1")}`, "2026-11-04"]]);
  const content = ["id,date,amount,currency,description", "s1,2026-11-03,-4.20,EUR,CAFE UNO", "s2,2026-11-04,-4.20,EUR,CAFE DOS"].join("\n");
  const plan = await env.call<{ counts: unknown }>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content });
  assert.deepEqual(plan.counts, { insert: 0, same: 2, conflict: 0 });
});
