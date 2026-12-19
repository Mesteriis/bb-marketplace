import assert from "node:assert/strict";
import { test } from "node:test";
import { createHeavyTracker } from "../src/adapters/bb/heavy-tracker.ts";

const MINUTE = 60_000;

function make({ enabled = true, intervalMs = MINUTE } = {}) {
  const clock = { now: 1_000_000 };
  const flag = { enabled };
  const tracker = createHeavyTracker({ enabled: () => flag.enabled, now: () => clock.now, intervalMs: () => intervalMs });
  return { tracker, clock, flag };
}
const load = (entries) => new Map(Object.entries(entries));

test("two stored readings at one and a half cores make a thread weigh two places", () => {
  const { tracker, clock } = make();
  tracker.observe(clock.now, load({ thr_a: 1.5 }), ["thr_a"]);
  assert.equal(tracker.weightOf("thr_a"), 1);
  tracker.observe(clock.now, load({ thr_a: 1.5 }), ["thr_a"]);
  assert.equal(tracker.weightOf("thr_a"), 2);
});

test("an unknown thread weighs one", () => {
  const { tracker, clock } = make();
  tracker.observe(clock.now, load({ thr_a: 1.5 }), ["thr_a"]);
  tracker.observe(clock.now, load({ thr_a: 1.5 }), ["thr_a"]);
  assert.equal(tracker.weightOf("thr_nobody"), 1);
});

test("with the setting off every thread weighs one at once, and two again when it is switched back on", () => {
  const { tracker, clock, flag } = make();
  for (let i = 0; i < 2; i += 1) tracker.observe(clock.now, load({ thr_a: 1.5 }), ["thr_a"]);
  flag.enabled = false;
  assert.equal(tracker.weightOf("thr_a"), 1);
  flag.enabled = true;
  assert.equal(tracker.weightOf("thr_a"), 2);
});

test("the heavy mark expires when the last stored reading is older than three intervals", () => {
  const { tracker, clock } = make({ intervalMs: MINUTE });
  const at = clock.now;
  for (let i = 0; i < 2; i += 1) tracker.observe(at, load({ thr_a: 1.5 }), ["thr_a"]);
  clock.now = at + 179_000;
  assert.equal(tracker.weightOf("thr_a"), 2);
  clock.now = at + 181_000;
  assert.equal(tracker.weightOf("thr_a"), 1);
});

test("a fresh reading after the sampler slept does not bring the old mark back without two readings", () => {
  const { tracker, clock } = make();
  const at = clock.now;
  for (let i = 0; i < 2; i += 1) tracker.observe(at, load({ thr_a: 1.5 }), ["thr_a"]);
  clock.now = at + 10 * MINUTE;
  assert.equal(tracker.weightOf("thr_a"), 1);
  tracker.observe(clock.now, load({ thr_a: 0.2 }), ["thr_a"]);
  tracker.observe(clock.now, load({ thr_a: 0.2 }), ["thr_a"]);
  assert.equal(tracker.weightOf("thr_a"), 1);
});

test("a running thread missing from the reading used no CPU and counts as zero cores", () => {
  const { tracker, clock } = make();
  for (let i = 0; i < 2; i += 1) tracker.observe(clock.now, load({ thr_a: 1.5 }), ["thr_a"]);
  for (let i = 0; i < 2; i += 1) tracker.observe(clock.now, load({}), ["thr_a"]);
  assert.equal(tracker.weightOf("thr_a"), 1);
});

test("a thread that is no longer running is forgotten, so it starts over when it runs again", () => {
  const { tracker, clock } = make();
  for (let i = 0; i < 2; i += 1) tracker.observe(clock.now, load({ thr_a: 1.5 }), ["thr_a"]);
  tracker.observe(clock.now, load({ thr_a: 1.5 }), []);
  assert.equal(tracker.weightOf("thr_a"), 1);
  tracker.observe(clock.now, load({ thr_a: 1.5 }), ["thr_a"]);
  assert.equal(tracker.weightOf("thr_a"), 1, "one reading after the gap is not two in a row");
});

test("the tracker holds no more than the running threads", () => {
  const { tracker, clock } = make();
  const cores = load(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`thr_${i}`, 1.5])));
  tracker.observe(clock.now, cores, ["thr_0", "thr_1"]);
  assert.equal(tracker.size(), 2);
});

test("heavyIds lists the threads that weigh two now, and nothing when the setting is off or the mark is stale", () => {
  const { tracker, clock, flag } = make();
  const at = clock.now;
  for (let i = 0; i < 2; i += 1) tracker.observe(at, load({ thr_a: 1.5, thr_b: 0.1 }), ["thr_a", "thr_b"]);
  assert.deepEqual(tracker.heavyIds(), ["thr_a"]);
  flag.enabled = false;
  assert.deepEqual(tracker.heavyIds(), []);
  flag.enabled = true;
  clock.now = at + 181_000;
  assert.deepEqual(tracker.heavyIds(), []);
});

test("a heavy mark runs out three intervals after the last stored reading", () => {
  const { tracker, clock } = make({ intervalMs: MINUTE });
  tracker.observe(clock.now, load({ thr_a: 1.5 }), ["thr_a"]);
  assert.equal(tracker.expiresAt(), clock.now + 180_000);
});
