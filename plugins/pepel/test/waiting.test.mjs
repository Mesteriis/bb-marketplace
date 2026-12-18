import assert from "node:assert/strict";
import { test } from "node:test";
import { createWaiting } from "../src/adapters/bb/waiting.ts";

const ours = (id, threadId) => ({ id, threadId, waitingOn: { kind: "plugin", pluginId: "makosh-pepel" } });

test("a row held by this plugin counts its thread", () => {
  const w = createWaiting("makosh-pepel");
  w.queued(ours("q1", "thr_b1"));
  assert.deepEqual(w.threads(), ["thr_b1"]);
});

test("a thread stays while one of its rows remains", () => {
  const w = createWaiting("makosh-pepel");
  w.queued(ours("q1", "thr_b1"));
  w.queued(ours("q2", "thr_b1"));
  w.gone(ours("q1", "thr_b1"));
  assert.deepEqual(w.threads(), ["thr_b1"]);
  w.gone(ours("q2", "thr_b1"));
  assert.deepEqual(w.threads(), []);
});

test("a row held by another plugin is ignored", () => {
  const w = createWaiting("makosh-pepel");
  w.queued({ id: "q1", threadId: "thr_b1", waitingOn: { kind: "plugin", pluginId: "concurrency-limit" } });
  w.queued({ id: "q2", threadId: "thr_b2", waitingOn: { kind: "thread-busy" } });
  assert.deepEqual(w.threads(), []);
});

test("a row that moves to another wait is released", () => {
  const w = createWaiting("makosh-pepel");
  w.queued(ours("q1", "thr_b1"));
  w.queued({ id: "q1", threadId: "thr_b1", waitingOn: null });
  assert.deepEqual(w.threads(), []);
});

test("forget drops a thread with all its rows", () => {
  const w = createWaiting("makosh-pepel");
  w.queued(ours("q1", "thr_b1"));
  w.queued(ours("q2", "thr_b1"));
  w.forget("thr_b1");
  assert.deepEqual(w.threads(), []);
});

test("threads are listed once, in insertion order", () => {
  const w = createWaiting("makosh-pepel");
  w.queued(ours("q1", "thr_b2"));
  w.queued(ours("q2", "thr_b1"));
  w.queued(ours("q3", "thr_b2"));
  assert.deepEqual(w.threads(), ["thr_b2", "thr_b1"]);
});

test("odd input never throws", () => {
  const w = createWaiting("makosh-pepel");
  assert.doesNotThrow(() => {
    w.gone(ours("nope", "thr_x"));
    w.forget("thr_x");
    w.queued(null);
    w.queued(undefined);
    w.queued({});
    w.queued({ id: "q1" });
    w.queued({ id: "q1", threadId: "t", waitingOn: undefined });
    w.gone(null);
    w.gone({});
    w.forget(undefined);
  });
  assert.deepEqual(w.threads(), []);
});

test("gone says whether it released a row this plugin held", () => {
  const w = createWaiting("makosh-pepel");
  w.queued(ours("q1", "thr_b1"));
  assert.equal(w.gone(ours("q1", "thr_b1")), true);
  assert.equal(w.gone(ours("q1", "thr_b1")), false);
  assert.equal(w.gone(ours("q9", "thr_zz")), false);
  assert.equal(w.gone({ id: 1 }), false);
});

test("queued says whether it released a row this plugin held", () => {
  const w = createWaiting("makosh-pepel");
  assert.equal(w.queued(ours("q1", "thr_b1")), false);
  const taken = { id: "q1", threadId: "thr_b1", waitingOn: { kind: "plugin", pluginId: "concurrency-limit" } };
  assert.equal(w.queued(taken), true);
  assert.equal(w.queued(taken), false);
  assert.equal(w.queued({ id: "q2", threadId: "thr_b2", waitingOn: null }), false);
  assert.equal(w.queued(null), false);
  assert.deepEqual(w.threads(), []);
});

// Slice 6: rows with a reason and a time.
const row = (id, threadId, createdAt, reason = "2 of 2 subthreads running", pluginId = "makosh-pepel") => ({
  id, threadId, createdAt, waitingOn: { kind: "plugin", pluginId, reason },
});

test("rows gives one entry per thread: the earliest row, longest wait first", () => {
  const w = createWaiting("makosh-pepel");
  w.queued(row("q1", "thr_a", 2000, "late"));
  w.queued(row("q2", "thr_a", 1000, "early"));
  w.queued(row("q3", "thr_b", 3000, "b"));
  w.queued(row("q4", "thr_c", 500, "c"));
  assert.deepEqual(w.rows(), [
    { threadId: "thr_c", reason: "c", since: 500 },
    { threadId: "thr_a", reason: "early", since: 1000 },
    { threadId: "thr_b", reason: "b", since: 3000 },
  ]);
});

test("a row without a time takes the clock's time of its arrival, and keeps it", () => {
  let now = 7000;
  const w = createWaiting("makosh-pepel", () => now);
  w.queued({ id: "q1", threadId: "thr_a", waitingOn: { kind: "plugin", pluginId: "makosh-pepel" } });
  now = 9000;
  w.queued({ id: "q1", threadId: "thr_a", waitingOn: { kind: "plugin", pluginId: "makosh-pepel" } });
  assert.deepEqual(w.rows(), [{ threadId: "thr_a", reason: "", since: 7000 }]);
});

test("seed takes only this plugin's rows and never throws on odd input", () => {
  const w = createWaiting("makosh-pepel", () => 5000);
  assert.doesNotThrow(() =>
    w.seed([
      row("q1", "thr_a", 1000),
      row("q2", "thr_b", 1500, "x", "other-plugin"),
      { id: "q3", waitingOn: { kind: "plugin", pluginId: "makosh-pepel", reason: "r" } },
      null,
      undefined,
      "junk",
      { id: "q4", threadId: "thr_d", waitingOn: { kind: "plugin", pluginId: "makosh-pepel", reason: "r" } },
    ]),
  );
  assert.deepEqual(w.rows(), [
    { threadId: "thr_a", reason: "2 of 2 subthreads running", since: 1000 },
    { threadId: "thr_d", reason: "r", since: 5000 },
  ]);
  assert.doesNotThrow(() => w.seed(null));
});

test("a seeded row that a later event moves to another holder releases and says so", () => {
  const w = createWaiting("makosh-pepel");
  w.seed([row("q1", "thr_a", 1000)]);
  assert.equal(w.queued({ id: "q1", threadId: "thr_a", waitingOn: { kind: "thread-busy" } }), true);
  assert.deepEqual(w.rows(), []);
});

test("an event row the start-up read repeats is not counted twice", () => {
  const w = createWaiting("makosh-pepel");
  w.queued(row("q1", "thr_a", 1000));
  w.seed([row("q1", "thr_a", 1000)]);
  w.gone(row("q1", "thr_a", 1000));
  assert.deepEqual(w.threads(), []);
});
