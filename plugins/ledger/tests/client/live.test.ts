// «Данные изменились в фоне»: the open screens read again at the first signal and at most once more for every signal
// that comes within the next two seconds — a burst of background jobs is one more read, not one per job.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createLive, liveQuietMs } from "../../src/adapters/bb/client/live.ts";

function stand() {
  const timers: { run(): void; ms: number }[] = [];
  const live = createLive({ after(run, ms) { timers.push({ run, ms }); } });
  const heard: number[] = [];
  live.subscribe(() => heard.push(live.revision()));
  /** The window's end. */
  const elapse = () => { const due = timers.splice(0); for (const timer of due) timer.run(); };
  return { live, heard, timers, elapse };
}

test("the first signal is heard at once", () => {
  const { live, heard, timers } = stand();
  assert.equal(live.revision(), 0);
  live.signal();
  assert.deepEqual(heard, [1]);
  assert.deepEqual(timers.map(timer => timer.ms), [2000]);
  assert.equal(liveQuietMs, 2000);
});

test("signals within two seconds of it are heard as one, when the two seconds end", () => {
  const { live, heard, elapse } = stand();
  live.signal();
  live.signal();
  live.signal();
  live.signal();
  assert.deepEqual(heard, [1]);
  elapse();
  assert.deepEqual(heard, [1, 2]);
});

test("after a quiet two seconds nothing more is heard, and the next signal is heard at once again", () => {
  const { live, heard, elapse } = stand();
  live.signal();
  elapse();
  assert.deepEqual(heard, [1]);
  live.signal();
  assert.deepEqual(heard, [1, 2]);
});

test("a late signal's read opens a window of its own: a third burst is one more read", () => {
  const { live, heard, elapse } = stand();
  live.signal();
  live.signal();
  elapse();
  live.signal();
  assert.deepEqual(heard, [1, 2]);
  elapse();
  assert.deepEqual(heard, [1, 2, 3]);
  elapse();
  assert.deepEqual(heard, [1, 2, 3]);
});

test("a listener that left hears nothing more", () => {
  const { live, heard } = stand();
  const others: number[] = [];
  const leave = live.subscribe(() => others.push(live.revision()));
  leave();
  live.signal();
  assert.deepEqual([heard, others], [[1], []]);
});
