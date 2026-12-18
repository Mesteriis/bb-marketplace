import assert from "node:assert/strict";
import { test } from "node:test";
import { partitionThreads } from "../src/core/thread-partition.ts";

const row = (n) => ({ thread: { threadId: `thr_${n}`, title: `T${n}` }, present: true });
const ids = (rows) => rows.map((r) => r.thread.threadId);
const input = (over = {}) => ({
  busy: [], idle: [], running: [], mains: [], runsTurn: () => false, ...over,
});

test("a main thread in the CPU sample is listed only among the main threads", () => {
  const out = partitionThreads(input({
    busy: [row(1), row(2)],
    idle: [row(3)],
    mains: [{ threadId: "thr_2", title: "T2" }, { threadId: "thr_9", title: null }],
  }));
  assert.deepEqual(ids(out.restBusy), ["thr_1"]);
  assert.deepEqual(ids(out.restIdle), ["thr_3"]);
  assert.deepEqual(out.sampledRunning, []);
  assert.deepEqual(out.mains.map((m) => m.threadId), ["thr_2", "thr_9"]);
});

test("a sampled subthread keeps its place; a quiet one is listed apart; a thread not running stays under no turn", () => {
  const running = [{ threadId: "thr_1", title: "T1" }, { threadId: "thr_5", title: "T5" }];
  const out = partitionThreads(input({
    busy: [row(1), row(4)],
    idle: [row(6)],
    running,
    runsTurn: (id) => id === "thr_1" || id === "thr_5",
  }));
  assert.deepEqual(ids(out.sampledRunning), ["thr_1"]);
  assert.deepEqual(out.quietRunning, [{ threadId: "thr_5", title: "T5" }]);
  assert.deepEqual(ids(out.restBusy), ["thr_4"]);
  assert.deepEqual(ids(out.restIdle), ["thr_6"]);
});

test("the empty text is off whenever a main thread runs, and on only with nothing at all", () => {
  assert.equal(partitionThreads(input()).empty, true);
  assert.equal(partitionThreads(input({ mains: [{ threadId: "thr_1", title: null }] })).empty, false);
  assert.equal(partitionThreads(input({ mains: null })).empty, true);
  assert.equal(partitionThreads(input({ busy: [row(1)] })).empty, false);
  assert.equal(partitionThreads(input({ busy: [row(1)] })).listed, 1);
});

test("a family row whose main thread is not running does not take the thread out of the idle list", () => {
  const out = partitionThreads(input({
    idle: [row(1)],
    mains: [{ threadId: "thr_1", title: "T1", mainRunning: false }],
  }));
  assert.deepEqual(ids(out.restIdle), ["thr_1"]);
  assert.deepEqual(out.mains.map((m) => m.threadId), ["thr_1"]);
  const running = partitionThreads(input({
    idle: [row(1)],
    mains: [{ threadId: "thr_1", title: "T1", mainRunning: true }],
  }));
  assert.deepEqual(ids(running.restIdle), []);
});
