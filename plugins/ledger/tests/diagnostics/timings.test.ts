// How long each call of Ledger takes, by its name: so a slow one is found by name, not guessed. Names and times only —
// never what a call was given or answered.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createTimings, slowCallMs } from "../../src/core/diagnostics/timings.ts";
import { createMeasure } from "../../src/adapters/bb/diagnostics/measure.ts";

test("calls are counted by name: how many, the sum, the longest, the last one and the failed", () => {
  const timings = createTimings();
  timings.record("forecast.view", 310, "2026-12-12T10:00:00.000Z", false);
  timings.record("forecast.view", 2, "2026-12-12T10:00:05.000Z", false);
  timings.record("accounts.transfers", 1500, "2026-12-12T10:00:01.000Z", true);
  assert.deepEqual(timings.list(), [
    { name: "accounts.transfers", count: 1, totalMs: 1500, maxMs: 1500, lastMs: 1500, lastAt: "2026-12-12T10:00:01.000Z", failed: 1 },
    { name: "forecast.view", count: 2, totalMs: 312, maxMs: 310, lastMs: 2, lastAt: "2026-12-12T10:00:05.000Z", failed: 0 },
  ]);
});

test("the list goes from the longest call down, equal ones by name; times are whole milliseconds", () => {
  const timings = createTimings();
  timings.record("b.read", 20.4, "2026-12-12T10:00:00.000Z", false);
  timings.record("a.read", 20.4, "2026-12-12T10:00:00.000Z", false);
  timings.record("c.read", 20.6, "2026-12-12T10:00:00.000Z", false);
  assert.deepEqual(timings.list().map(row => [row.name, row.maxMs]), [["c.read", 21], ["a.read", 20], ["b.read", 20]]);
});

function stand() {
  const state = { now: 0, warnings: [] as string[] };
  const measure = createMeasure({ now: () => state.now, clock: () => "2026-12-12T10:00:00.000Z", warn: message => state.warnings.push(message) });
  return { state, measure };
}

test("a measured call answers as it did, and its time is kept; a quick one is not warned about", async () => {
  const { state, measure } = stand();
  const answer = await measure.run("personal.summary", async () => { state.now += 12; return "итоги"; });
  assert.equal(answer, "итоги");
  assert.deepEqual(measure.list(), [{ name: "personal.summary", count: 1, totalMs: 12, maxMs: 12, lastMs: 12, lastAt: "2026-12-12T10:00:00.000Z", failed: 0 }]);
  assert.deepEqual(state.warnings, []);
});

test("a call of a second or longer is warned about by its name and time, without what it was given", async () => {
  const { state, measure } = stand();
  assert.equal(slowCallMs, 1000);
  await measure.run("forecast.view", () => { state.now += 999; return { secret: "1 200,00 €" }; });
  assert.deepEqual(state.warnings, []);
  await measure.run("zenmoney.sync", () => { state.now += 1500; return { token: "synthetic-token" }; });
  assert.deepEqual(state.warnings, ["Долгий вызов Ledger: zenmoney.sync — 1500 мс."]);
});

test("a failed call fails as it did and is counted as failed with its time", async () => {
  const { state, measure } = stand();
  await assert.rejects(measure.run("accounts.confirmTransfer", async () => { state.now += 40; throw new Error("Пара больше не предлагается"); }),
    /Пара больше не предлагается/u);
  assert.deepEqual(measure.list().map(row => [row.name, row.count, row.failed, row.lastMs]), [["accounts.confirmTransfer", 1, 1, 40]]);
});

test("a handler that answers at once (no promise) is measured too", async () => {
  const { measure } = stand();
  assert.equal(await measure.run("accounts.list", () => 7), 7);
  assert.equal(measure.list()[0].count, 1);
});
