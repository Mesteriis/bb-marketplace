import assert from "node:assert/strict";
import { test } from "node:test";
import { INITIAL_LIMIT_STATE, decideLimit } from "../src/core/limit-rule.ts";

const config = { min: 2, max: 12, hostMax: 18, foreignShare: 0.3 };
/** A sample that neither lowers nor counts as calm, with all the load coming from BB. */
const steady = { load1: 1.0, load5: 1.0, pressure: "normal", thermal: 0, bbShare: 1 };
const calm = { ...steady, load1: 0.5, load5: 0.5 };
const decide = (input, current, state = INITIAL_LIMIT_STATE, cfg = config) =>
  decideLimit({ ...steady, ...input }, current, state, cfg);
/** Feeds the samples in order and returns every decision. */
function run(inputs, current, cfg = config) {
  let state = INITIAL_LIMIT_STATE;
  let limit = current;
  return inputs.map((input) => {
    const decision = decideLimit({ ...steady, ...input }, limit, state, cfg);
    state = decision.state;
    limit = decision.limit;
    return decision;
  });
}

test("load above 2× cores lowers by 2, from 1.5× to 2× by 1, below that nothing", () => {
  assert.deepEqual([decide({ load1: 2.01 }, 8).limit, decide({ load1: 2.01 }, 8).cause], [6, "load"]);
  assert.deepEqual([decide({ load1: 2.0 }, 8).limit, decide({ load1: 2.0 }, 8).cause], [7, "load"]);
  assert.deepEqual([decide({ load1: 1.5 }, 8).limit, decide({ load1: 1.5 }, 8).cause], [7, "load"]);
  assert.deepEqual([decide({ load1: 1.49 }, 8).limit, decide({ load1: 1.49 }, 8).cause], [8, null]);
});

test("memory pressure lowers whatever the load: critical by 2, warn by 1", () => {
  const critical = decide({ load1: 0.1, load5: 0.1, pressure: "critical" }, 8);
  assert.deepEqual([critical.limit, critical.cause], [6, "memory"]);
  const warn = decide({ load1: 0.1, load5: 0.1, pressure: "warn" }, 8);
  assert.deepEqual([warn.limit, warn.cause, warn.state.calm], [7, "memory", 0]);
});

test("heavy thermal pressure lowers by 1; moderate does nothing", () => {
  const heavy = decide({ thermal: 2 }, 8);
  assert.deepEqual([heavy.limit, heavy.cause], [7, "thermal"]);
  assert.deepEqual([decide({ thermal: 1 }, 8).limit, decide({ thermal: 1 }, 8).cause], [8, null]);
  assert.equal(decide({ thermal: null }, 8).limit, 8);
});

test("the strongest reason decides: load over 2× beats warn, critical beats load", () => {
  assert.deepEqual([decide({ load1: 2.5, pressure: "warn" }, 8).limit, decide({ load1: 2.5, pressure: "warn" }, 8).cause], [6, "load"]);
  assert.equal(decide({ load1: 1.6, pressure: "critical" }, 8).cause, "memory");
  assert.equal(decide({ load1: 1.6, pressure: "critical" }, 8).limit, 6);
});

test("the limit never goes below the minimum", () => {
  assert.equal(decide({ load1: 3 }, 3).limit, 2);
  const atFloor = decide({ load1: 3 }, 2);
  assert.deepEqual([atFloor.limit, atFloor.cause], [2, null]);
});

test("after a lowering the next one waits until the third sample", () => {
  const decisions = run([{ load1: 3 }, { load1: 3 }, { load1: 3 }, { load1: 3 }, { load1: 3 }], 12);
  assert.deepEqual(decisions.map((d) => d.limit), [10, 10, 10, 8, 8]);
  assert.deepEqual(decisions.map((d) => d.cause), ["load", "cooldown", "cooldown", "load", "cooldown"]);
});

test("five calm samples in a row raise by 1 and the count starts over", () => {
  const decisions = run([calm, calm, calm, calm, calm, calm], 6);
  assert.deepEqual(decisions.map((d) => d.limit), [6, 6, 6, 6, 7, 7]);
  assert.deepEqual(decisions.map((d) => d.cause), [null, null, null, null, "calm", null]);
  assert.equal(decisions[5].state.calm, 1);
});

test("a sample that is not calm restarts the count", () => {
  const decisions = run([calm, calm, calm, calm, { load1: 0.8, load5: 0.5 }, calm, calm, calm, calm, calm], 6);
  assert.deepEqual(decisions.map((d) => d.limit), [6, 6, 6, 6, 6, 6, 6, 6, 6, 7]);
});

test("calm needs load1 under 0.8, load5 under 1.0, no memory pressure and no heavy heat", () => {
  const fifth = (input) => run([input, input, input, input, input], 6)[4].limit;
  assert.equal(fifth({ load1: 0.79, load5: 0.99 }), 7);
  assert.equal(fifth({ load1: 0.8, load5: 0.5 }), 6);
  assert.equal(fifth({ load1: 0.5, load5: 1.0 }), 6);
  assert.equal(fifth({ ...calm, thermal: 1 }), 7);
  assert.equal(fifth({ ...calm, pressure: null }), 7);
  assert.equal(fifth({ ...calm, thermal: null }), 7);
});

test("a raise stops at the configured maximum and at the host's own limit", () => {
  const five = [calm, calm, calm, calm, calm];
  assert.equal(run(five, 12)[4].limit, 12);
  assert.equal(run(five, 12)[4].cause, null);
  assert.equal(run(five, 10, { ...config, hostMax: 10 })[4].limit, 10);
  assert.equal(run(five, 9, { ...config, hostMax: 10 })[4].limit, 10);
});

test("load and heat that BB did not cause do not lower the limit; memory still does", () => {
  const foreign = decide({ load1: 2.5, bbShare: 0.29 }, 8);
  assert.deepEqual([foreign.limit, foreign.cause], [8, "foreign"]);
  assert.equal(decide({ load1: 2.5, bbShare: 0.3 }, 8).limit, 6);
  assert.equal(decide({ load1: 2.5, bbShare: null }, 8).limit, 6);
  assert.equal(decide({ thermal: 3, bbShare: 0.1 }, 8).cause, "foreign");
  const memory = decide({ pressure: "critical", bbShare: 0.1 }, 8);
  assert.deepEqual([memory.limit, memory.cause], [6, "memory"]);
});

test("a limit outside the bounds is brought back before anything else", () => {
  const high = decide({ load1: 3 }, 18);
  assert.deepEqual([high.limit, high.cause, high.state], [12, "clamp", INITIAL_LIMIT_STATE]);
  assert.deepEqual([decide({}, 1).limit, decide({}, 1).cause], [2, "clamp"]);
  assert.equal(decide({}, 0).limit, 2);
  assert.equal(decide({}, 14, undefined, { ...config, hostMax: 10 }).limit, 10);
});

test("three samples in a row asking to go below the minimum report the limit as stuck, once", () => {
  const decisions = run([{ load1: 3 }, { load1: 3 }, { load1: 3 }, { load1: 3 }, steady, { load1: 3 }], 2);
  assert.deepEqual(decisions.map((d) => d.stuck), [false, false, true, false, false, false]);
  assert.deepEqual(decisions.map((d) => d.limit), [2, 2, 2, 2, 2, 2]);
  assert.equal(run([{ load1: 3, bbShare: 0.1 }, { load1: 3, bbShare: 0.1 }, { load1: 3, bbShare: 0.1 }], 2)[2].stuck, false);
});

test("memory pressure still lowers when the load beside it is not BB's", () => {
  const warn = decide({ load1: 1.6, pressure: "warn", bbShare: 0.1 }, 8);
  assert.deepEqual([warn.limit, warn.cause], [7, "memory"]);
  const heavy = decide({ load1: 2.5, pressure: "warn", bbShare: 0.1 }, 8);
  assert.deepEqual([heavy.limit, heavy.cause], [7, "memory"]);
  const hot = decide({ thermal: 3, pressure: "warn", bbShare: 0.1 }, 8);
  assert.deepEqual([hot.limit, hot.cause], [7, "memory"]);
});

test("the rule never sets a limit above the host's automatic one, even with a higher minimum", () => {
  const tall = { ...config, min: 20, max: 30, hostMax: 18 };
  assert.deepEqual([decide({}, 18, undefined, tall).limit, decide({}, 18, undefined, tall).cause], [18, null]);
  assert.deepEqual([decide({}, 25, undefined, tall).limit, decide({}, 25, undefined, tall).cause], [18, "clamp"]);
  const tiny = { ...config, hostMax: 1 };
  assert.deepEqual([decide({}, 1, undefined, tiny).limit, decide({}, 1, undefined, tiny).cause], [1, null]);
  assert.equal(decide({ load1: 3 }, 1, undefined, tiny).limit, 1);
});

test("heat lowers the limit only while the machine is actually loaded", () => {
  const loaded = decide({ thermal: 2, load1: 0.8 }, 8);
  assert.deepEqual([loaded.limit, loaded.cause], [7, "thermal"]);
  const light = decide({ thermal: 2, load1: 0.79 }, 8);
  assert.deepEqual([light.limit, light.cause], [8, null]);
  assert.equal(decide({ thermal: 4, load1: 0.43, load5: 0.71 }, 8).limit, 8);
  // The run that took the limit from 7 to 2 on 2026-12-17: heavy heat, load never above 1.05× cores.
  const evening = run([
    { thermal: 2, load1: 0.95, load5: 0.93 }, {}, {}, { thermal: 2, load1: 1.01, load5: 0.99 }, {}, {},
    { thermal: 2, load1: 0.43, load5: 0.71 }, {}, {}, { thermal: 2, load1: 0.79, load5: 0.88 },
  ], 7);
  assert.deepEqual(evening.filter((d) => d.cause === "thermal").map((d) => d.limit), [6, 5]);
  assert.equal(evening.at(-1).limit, 5);
});

test("heat alone does not stop the limit from rising once the load is calm", () => {
  const five = (thermal) => run(Array.from({ length: 5 }, () => ({ ...calm, thermal })), 6)[4];
  assert.deepEqual([five(2).limit, five(2).cause], [7, "calm"]);
  assert.equal(five(4).limit, 7);
});
