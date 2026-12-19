import assert from "node:assert/strict";
import { test } from "node:test";
import { NOT_HEAVY, nextHeavy } from "../src/core/heavy.ts";

const run = (start, readings) => readings.reduce((state, cores) => nextHeavy(state, cores), start);
const HEAVY = { heavy: true, high: 2, low: 0 };

test("two readings in a row at a core or more make a thread heavy", () => {
  assert.equal(run(NOT_HEAVY, [1.2, 1.1]).heavy, true);
  assert.equal(run(NOT_HEAVY, [1.2]).heavy, false);
});

test("a reading below a core between them starts the count over", () => {
  assert.equal(run(NOT_HEAVY, [1.2, 0.9, 1.3]).heavy, false);
});

test("a whole core counts: the threshold is inclusive", () => {
  assert.equal(run(NOT_HEAVY, [1.0, 1.0]).heavy, true);
});

test("a heavy thread stays heavy until two readings in a row fall below half a core", () => {
  assert.equal(run(HEAVY, [0.4, 0.6, 0.4]).heavy, true);
  assert.equal(run(HEAVY, [0.4, 0.6, 0.4, 0.4]).heavy, false);
  assert.equal(run(HEAVY, [0.4, 0.4]).heavy, false);
});

test("between the two thresholds the state holds", () => {
  assert.equal(run(HEAVY, [0.7, 0.7, 0.7]).heavy, true);
  assert.equal(run(NOT_HEAVY, [0.7, 0.7, 0.7]).heavy, false);
});

test("half a core is not below the turn-off threshold", () => {
  assert.equal(run(HEAVY, [0.5, 0.5]).heavy, true);
});

test("a thread that turned off needs two fresh readings to turn on again", () => {
  const off = run(HEAVY, [0.1, 0.1]);
  assert.equal(off.heavy, false);
  assert.equal(nextHeavy(off, 2).heavy, false);
  assert.equal(run(off, [2, 2]).heavy, true);
});
