import assert from "node:assert/strict";
import { test } from "node:test";
import { tx } from "../zenmoney/fake.ts";
import { zenmoneyServer } from "../zenmoney/server-fixture.ts";

const base = { income: 0, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3 };

test("операция ZenMoney с открытым «Требует решения» и ждущие строки выписки не участвуют в подписках", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  for (const [index, date] of ["2026-08-05", "2026-09-05", "2026-10-05", "2026-11-05"].entries()) {
    env.zm.transaction({ ...base, id: tx(String(index + 1)), date, outcome: 7.5, payee: "Synthetic Cloud" });
  }
  await env.call("zenmoney.sync");
  // Two statement rows of the same amount on the day of the November charge: they wait, the ZenMoney operation is in doubt.
  const content = ["id,date,amount,currency,description", "s1,2026-11-05,-7.50,EUR,SYNTHETIC CLOUD", "s2,2026-11-05,-7.50,EUR,SYNTHETIC CLOUD"].join("\n");
  const plan = await env.call<{ token: string; counts: unknown }>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content });
  await env.call("accounts.applyImport", { id: env.accounts.bbva, format: "csv", content, confirmation: plan.token });
  assert.deepEqual(plan.counts, { insert: 0, same: 0, conflict: 0, pending: 2 });

  const { rows } = await env.call<{ rows: { id: string; title: string; lastDate: string }[] }>("subscriptions.list");
  assert.deepEqual(rows.map(row => [row.title, row.lastDate]), [["Synthetic Cloud", "2026-10-05"]]);
  const card = await env.call<{ operations: { id: string }[] }>("subscriptions.get", { id: rows[0].id });
  assert.deepEqual(card.operations.map(row => row.id), [`zm:${tx("3")}`, `zm:${tx("2")}`, `zm:${tx("1")}`]);
});
