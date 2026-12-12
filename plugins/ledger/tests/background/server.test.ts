// The real server: a schedule that changed the data publishes one signal without any of the data; the day's turn
// warms the caches and tells the screen; a schedule with nothing to do is silent; the warming writes nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";
import { tx } from "../zenmoney/fake.ts";
import { zenmoneyServer } from "../zenmoney/server-fixture.ts";

type Row = { name: string; count: number };
const signals = (harness: { inspection: { realtimeSignals: { channel: string; payload: unknown }[] } }) => harness.inspection.realtimeSignals;

test("the day's turn: nothing within a day; on another day the caches are warmed and one signal says «day-rollover»", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-12T10:00:00Z") });
  const { rpc, unlock, harness, bb } = await setup(t);
  // A session of its own for each read: the first one ends with the day.
  const timings = async () => new Map(((await rpc("diagnostics.timings", { token: await unlock() })) as { rows: Row[] }).rows.map(row => [row.name, row.count]));
  await harness.behavior.runSchedule("day-rollover");
  // A schedule with nothing to do writes nothing and says nothing.
  await harness.behavior.runSchedule("contract-review");
  assert.deepEqual(signals(harness), []);
  assert.equal((await timings()).get("фон: прогрев"), undefined);

  t.mock.timers.setTime(new Date("2026-12-13T00:05:00Z").getTime());
  const db = bb.storage.database();
  const changes = () => Number((db.prepare("SELECT total_changes() AS n").get() as { n: number }).n);
  const before = changes();
  await harness.behavior.runSchedule("day-rollover");
  assert.deepEqual(signals(harness), [{ channel: "ledger:data", payload: { source: "day-rollover", at: "2026-12-13T00:05:00.000Z" } }]);
  assert.equal((await timings()).get("фон: прогрев"), 1);
  assert.equal(changes(), before, "прогрев ничего не пишет");

  // The same day again: silent.
  await harness.behavior.runSchedule("day-rollover");
  assert.equal(signals(harness).length, 1);
});

test("a ZenMoney sync tells the screen once for a run that wrote, with the job's name and the time only", async t => {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  const quiet = signals(env.harness).length;
  env.zm.transaction({ income: 0, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3, id: tx("1"), date: "2026-11-03",
    outcome: 12.5, payee: "Mercadona" });
  await env.harness.behavior.runSchedule("zenmoney-sync");
  const added = signals(env.harness).slice(quiet);
  assert.equal(added.length, 1);
  assert.equal(added[0].channel, "ledger:data");
  assert.deepEqual(Object.keys(added[0].payload as object).sort(), ["at", "source"]);
  assert.equal((added[0].payload as { source: string }).source, "zenmoney-sync");
  assert.equal(JSON.stringify(added[0]).includes("Mercadona"), false);
});
