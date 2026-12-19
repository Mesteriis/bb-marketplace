import assert from "node:assert/strict";
import { test } from "node:test";
import { finishedDetail, finishedMarks, isFinishedSubthread } from "../src/core/finished-subthreads.ts";

const MIN = 60_000;
const base = {
  parentThreadId: "thr_m", status: "idle", queuedWork: "none", hasPendingInteraction: false,
  busy: 0, pinned: false, updatedAt: 0, openChildren: 0, lastReadAt: null, latestAttentionAt: null,
};
const at = { now: 31 * MIN, minutes: 30 };

test("an idle subthread nobody touched for the whole window is finished", () => {
  assert.equal(isFinishedSubthread(base, at), true);
});

test("any one sign of life keeps a subthread off the list", () => {
  const cases = [
    { parentThreadId: null }, { status: "active" }, { status: "starting" }, { queuedWork: "waiting" },
    { queuedWork: "failed" }, { hasPendingInteraction: true }, { busy: 1 }, { pinned: true }, { openChildren: 1 },
  ];
  for (const change of cases) assert.equal(isFinishedSubthread({ ...base, ...change }, at), false, JSON.stringify(change));
  assert.equal(isFinishedSubthread(base, { now: 29 * MIN, minutes: 30 }), false);
});

test("a subthread whose last turn failed is still listed, with a mark", () => {
  const failed = { ...base, status: "error" };
  assert.equal(isFinishedSubthread(failed, at), true);
  assert.deepEqual(finishedMarks(failed), ["failed"]);
});

test("marks: unread when attention came after the last read, never for a read one", () => {
  assert.deepEqual(finishedMarks({ ...base, lastReadAt: 10, latestAttentionAt: 20 }), ["unread"]);
  assert.deepEqual(finishedMarks({ ...base, status: "error", lastReadAt: 10, latestAttentionAt: 20 }), ["failed", "unread"]);
  assert.deepEqual(finishedMarks({ ...base, lastReadAt: 20, latestAttentionAt: 20 }), []);
  assert.deepEqual(finishedMarks({ ...base, lastReadAt: null, latestAttentionAt: 20 }), ["unread"]);
  assert.deepEqual(finishedMarks(base), []);
});

test("the detail names the parent, the idle time and the marks", () => {
  assert.equal(finishedDetail({ parentTitle: "Main", idleMinutes: 45, marks: ["failed"] }), "under Main · idle 45 min · failed");
  assert.equal(finishedDetail({ parentTitle: null, idleMinutes: 45, marks: [] }), "idle 45 min");
  assert.equal(finishedDetail({ parentTitle: "Main", idleMinutes: 45, marks: ["failed", "unread"] }), "under Main · idle 45 min · failed · unread");
});

test("a parent that is gone is named as an archived thread", () => {
  assert.equal(finishedDetail({ parentTitle: null, parentGone: true, idleMinutes: 45, marks: [] }), "under an archived thread · idle 45 min");
  assert.equal(finishedDetail({ parentTitle: null, parentGone: true, idleMinutes: 45, marks: ["unread"] }), "under an archived thread · idle 45 min · unread");
});
