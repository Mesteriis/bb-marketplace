import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_ANSWER, runWithDeadline } from "../src/core/action-deadline.ts";

/** A timer the test fires by hand. */
function manualTimer() {
  const pending = new Map();
  let next = 1;
  return {
    set: (fn, ms) => (pending.set(next, { fn, ms }), next++),
    clear: (handle) => void pending.delete(handle),
    fire: () => [...pending.entries()].forEach(([handle, { fn }]) => (pending.delete(handle), fn())),
    count: () => pending.size,
    lastMs: () => [...pending.values()].at(-1)?.ms,
  };
}
const recorder = () => {
  const log = [];
  return { log, handlers: { onResult: (v) => log.push(`result:${v}`), onError: (m) => log.push(`error:${m}`), onDone: () => log.push("done") } };
};

test("the error line for an unanswered call", () => {
  assert.equal(NO_ANSWER, "No answer from Makosh Pepel; try again");
});

test("a call that never settles ends with the error and done once the deadline passes", () => {
  const timer = manualTimer();
  const { log, handlers } = recorder();
  runWithDeadline(() => new Promise(() => {}), 15000, timer, handlers);
  assert.equal(timer.lastMs(), 15000);
  assert.deepEqual(log, []);
  timer.fire();
  assert.deepEqual(log, ["error:No answer from Makosh Pepel; try again", "done"]);
});

test("a call that settles in time reports its result, no error, and drops the timer", async () => {
  const timer = manualTimer();
  const { log, handlers } = recorder();
  runWithDeadline(() => Promise.resolve("ok"), 15000, timer, handlers);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(log, ["result:ok", "done"]);
  assert.equal(timer.count(), 0);
});

test("a rejection in time reports its message", async () => {
  const timer = manualTimer();
  const { log, handlers } = recorder();
  runWithDeadline(() => Promise.reject(new Error("not a main thread")), 15000, timer, handlers);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(log, ["error:not a main thread", "done"]);
  assert.equal(timer.count(), 0);
});

test("a settle after the deadline changes nothing", async () => {
  const timer = manualTimer();
  const { log, handlers } = recorder();
  let resolve;
  runWithDeadline(() => new Promise((r) => (resolve = r)), 15000, timer, handlers);
  timer.fire();
  resolve("late");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(log, ["error:No answer from Makosh Pepel; try again", "done"]);
});

test("a call that throws at once reports its message", () => {
  const timer = manualTimer();
  const { log, handlers } = recorder();
  runWithDeadline(() => { throw new Error("boom"); }, 15000, timer, handlers);
  assert.deepEqual(log, ["error:boom", "done"]);
  assert.equal(timer.count(), 0);
});

test("done still runs when the report throws", () => {
  const timer = manualTimer();
  const log = [];
  const handlers = { onResult() {}, onError: () => { throw new Error("render failed"); }, onDone: () => log.push("done") };
  runWithDeadline(() => new Promise(() => {}), 15000, timer, handlers);
  assert.throws(() => timer.fire(), /render failed/);
  assert.deepEqual(log, ["done"]);
  assert.equal(timer.count(), 0);
});
