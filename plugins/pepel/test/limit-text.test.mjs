import assert from "node:assert/strict";
import { test } from "node:test";
import { holdLine, familyCaption, familyLine, mainsOutside, changeLine, describeLimit, changeSentence, limitLabel, subthreadsRunning, threadsHint, placesWord } from "../src/core/limit-text.ts";

const clock = (at) => `t${at}`;
const status = (over = {}) => ({
  available: true, hostId: "host_a1b2c3", limit: 6, ceiling: 18, automatic: 18, auto: true, hold: null, min: 2, max: 12, last: null, ...over,
});
const change = (over = {}) => ({
  at: 5, from: 8, to: 6, source: "rule", cause: "load", load1: 2.34, load5: 1.9, pressure: "normal", thermal: 0, bbShare: 0.8, ...over,
});

test("the label says the limit and who moves it", () => {
  assert.equal(limitLabel(status(), clock), "Subthread limit 6 · auto");
  assert.equal(limitLabel(status({ auto: false }), clock), "Subthread limit 6 · manual");
  assert.equal(limitLabel(status({ limit: 4, hold: { limit: 4, until: 90 } }), clock), "Subthread limit 4 · held until t90");
  assert.equal(limitLabel(status({ available: false, limit: null }), clock), "Subthread limit unavailable");
});

test("a change reads as its step, its time and its reason in numbers", () => {
  assert.equal(changeLine(change(), clock), "−2 at t5: load 2.34× cores");
  assert.equal(changeLine(change({ from: 6, to: 7, cause: "calm", load1: 0.4 }), clock), "+1 at t5: calm for 5 samples (load 0.4× cores)");
  assert.equal(changeLine(change({ cause: "memory", pressure: "critical" }), clock), "−2 at t5: memory pressure critical");
  assert.equal(changeLine(change({ from: 8, to: 7, cause: "memory", pressure: "warn" }), clock), "−1 at t5: memory pressure warn");
  assert.equal(changeLine(change({ from: 8, to: 7, cause: "thermal", thermal: 2 }), clock), "−1 at t5: thermal pressure heavy");
  assert.equal(changeLine(change({ from: 8, to: 7, cause: "thermal", thermal: 3 }), clock), "−1 at t5: thermal pressure trapping");
  assert.equal(changeLine(change({ from: 18, to: 12, cause: "clamp" }), clock), "−6 at t5: brought back inside the bounds");
  assert.equal(changeLine(change({ from: 6, to: 9, source: "manual", cause: null }), clock), "+3 at t5: changed outside Makosh Pepel");
  assert.equal(changeLine(change({ from: 11, to: 11, source: "migrate", cause: null }), clock), "+0 at t5: taken over from the host limit");
  assert.equal(changeLine(change({ from: 6, to: 4, source: "hold", cause: null }), clock), "−2 at t5: held by you");
});

test("when the host cannot be read the ceiling line says so", () => {
  const text = describeLimit(status({ ceiling: null, automatic: null }), [], clock);
  assert.equal(text[1], "Main threads are not counted; the host's own limit cannot be read right now.");
});

test("the status text lists the limit, the bounds, the hold and the latest changes", () => {
  const text = describeLimit(
    status({ hold: { limit: 6, until: 90 } }),
    [change(), change({ at: 3, from: 9, to: 8, load1: 1.6 })],
    clock,
  );
  assert.deepEqual(text, [
    "Subthread limit 6 · held until t90",
    "Main threads are not counted; host host_a1b2c3 allows 18 threads in all.",
    "The rule keeps the subthread limit within 2–12.",
    "Automatic adjustment: on (paused by the hold).",
    "Recent changes, newest first:",
    "  −2 at t5: load 2.34× cores",
    "  −1 at t3: load 1.6× cores",
  ]);
  assert.deepEqual(describeLimit(status({ auto: false }), [], clock), [
    "Subthread limit 6 · manual",
    "Main threads are not counted; host host_a1b2c3 allows 18 threads in all.",
    "The rule keeps the subthread limit within 2–12.",
    "Automatic adjustment: off.",
    "No changes recorded.",
  ]);
  assert.deepEqual(describeLimit(status({ available: false, limit: null, hostId: null, ceiling: null, automatic: null }), [], clock), [
    "Subthread limit unavailable",
    "The subthread limit is not known yet: the host limit has not been read. With several hosts, set limitHostId.",
  ]);
});

test("the popover says the last change as a sentence, and who made it", async () => {
  const { changeSentence } = await import("../src/core/limit-text.ts");
  assert.equal(changeSentence(change({ from: 5, to: 4, cause: "thermal", thermal: 2 }), clock), "Auto lowered the limit by 1 at t5: thermal pressure heavy.");
  assert.equal(changeSentence(change(), clock), "Auto lowered the limit by 2 at t5: load 2.34× cores.");
  assert.equal(changeSentence(change({ from: 6, to: 7, cause: "calm", load1: 0.4 }), clock), "Auto raised the limit by 1 at t5: calm for 5 samples (load 0.4× cores).");
  assert.equal(changeSentence(change({ from: 18, to: 12, cause: "clamp" }), clock), "Auto lowered the limit by 6 at t5: brought back inside the bounds.");
  assert.equal(changeSentence(change({ from: 6, to: 4, source: "hold", cause: null }), clock), "You set the limit to 4 at t5.");
  assert.equal(changeSentence(change({ from: 6, to: 9, source: "manual", cause: null }), clock), "The limit was set to 9 outside Makosh Pepel at t5.");
  assert.equal(changeSentence(change({ from: 11, to: 11, source: "migrate", cause: null }), clock), "The subthread limit was taken over from the host limit at t5.");
});

test("the footer hint counts subthreads against the limit and names the main threads outside it", () => {
  assert.equal(threadsHint(3, 8, 2), "3 of 8 subthreads running · 2 main threads outside the limit");
  assert.equal(threadsHint(3, 8, 1), "3 of 8 subthreads running · 1 main thread outside the limit");
  assert.equal(threadsHint(3, 8, 0), "3 of 8 subthreads running");
  assert.equal(threadsHint(3, 8, null), "3 of 8 subthreads running");
  assert.equal(threadsHint(1, null, 2), "1 subthread running · 2 main threads outside the limit");
});

test("the popover heading and the hint agree: with a limit it is always plural", () => {
  assert.equal(threadsHint(1, 8, 0), "1 of 8 subthreads running");
  assert.equal(subthreadsRunning(1, 8), "1 of 8 subthreads running");
  assert.equal(subthreadsRunning(1, null), "1 subthread running");
  assert.equal(subthreadsRunning(2, null), "2 subthreads running");
});

test("describeLimit prints one line per family under a heading, the waiting count only when above 0", () => {
  const families = [
    { threadId: "thr_m1", title: "Title", priority: "high", running: 2, share: 3, waiting: 1 },
    { threadId: "thr_m2", title: null, priority: "background", running: 0, share: 0, waiting: 0 },
  ];
  assert.deepEqual(describeLimit(status(), [], clock, families), [
    "Subthread limit 6 · auto",
    "Main threads are not counted; host host_a1b2c3 allows 18 threads in all.",
    "The rule keeps the subthread limit within 2–12.",
    "Automatic adjustment: on.",
    "Main threads by priority (places used of the share):",
    "  high        2 of 3  Title (thr_m1), 1 waiting",
    "  background  0 of 0  thr_m2",
    "No changes recorded.",
  ]);
  assert.equal(describeLimit(status(), [], clock, []).includes("Main threads by priority (places used of the share):"), false);
  assert.equal(describeLimit(status(), [], clock, null).length, 5);
});

test("only families whose main thread runs a turn count as main threads outside the limit", () => {
  const rows = [{ mainRunning: false }, { mainRunning: true }, { mainRunning: false }];
  assert.equal(mainsOutside(rows), 1);
  assert.equal(mainsOutside([{ mainRunning: false }]), 0);
  assert.equal(mainsOutside(null), null);
});

test("a family's caption says the places used of its share, then the ones waiting", () => {
  assert.equal(familyCaption({ priority: "high", running: 2, share: 3, waiting: 1 }), "2 of 3 · 1 waiting");
  assert.equal(familyCaption({ priority: "background", running: 1, share: 0, waiting: 0 }), "1 on spare places");
  assert.equal(familyCaption({ priority: "normal", running: 0, share: 2, waiting: 0 }), "0 of 2");
  assert.equal(familyCaption({ priority: "background", running: 1, share: 0, waiting: 2 }), "1 on spare places · 2 waiting");
  assert.equal(familyCaption({ priority: "background", running: 0, share: 0, waiting: 0 }), "on spare places");
  assert.equal(familyCaption({ priority: "normal", running: 1, share: 2, waiting: 0 }), "1 of 2");
});

test("a hold that ended reads as the limit coming back", () => {
  const at18 = () => "18:40";
  const ended = change({ from: 3, to: 11, source: "release", cause: null });
  assert.equal(changeLine(ended, at18), "+8 at 18:40: hold ended, back to 11");
  assert.equal(changeSentence(ended, at18), "The hold ended at 18:40; the limit is back to 11.");
});

test("the hold line says the limit and when it ends; zero says that nothing starts", () => {
  const at18 = () => "18:40";
  assert.equal(holdLine({ limit: 3, until: 1 }, at18), "Held at 3 until 18:40");
  assert.equal(holdLine({ limit: 0, until: 1 }, at18), "Held at 0 until 18:40: no subthread starts");
});

test("describeLimit lists who waits, longest first, with the bare duration", () => {
  const queue = [
    { threadId: "thr_b1", title: "B1", familyId: "thr_m2", cause: "limit", reason: "4 of 4 subthreads running", since: 1_000 },
    { threadId: "thr_b2", title: null, familyId: null, cause: "share", reason: "x", since: 290_000 },
    { threadId: "thr_b3", title: "B3", familyId: null, cause: null, reason: "held by something else", since: 295_000 },
  ];
  const lines = describeLimit(status(), [], clock, null, queue, 300_000);
  const at = lines.indexOf("Waiting, longest first:");
  assert.deepEqual(lines.slice(at), [
    "Waiting, longest first:",
    "  4 min  limit full  B1 (thr_b1)",
    "  <1 min  place kept for another main thread  thr_b2",
    "  <1 min  held by something else  B3 (thr_b3)",
    "No changes recorded.",
  ]);
});

test("describeLimit prints no waiting block for an empty or missing queue", () => {
  for (const queue of [null, []]) {
    assert.ok(!describeLimit(status(), [], clock, null, queue, 0).some((line) => line.startsWith("Waiting")));
  }
});

test("places read as used of the limit, with the subthreads that hold them", () => {
  assert.equal(placesWord(3, 4, 2), "3 of 4 places · 2 subthreads");
  assert.equal(placesWord(2, 4, 1), "2 of 4 places · 1 subthread");
  assert.equal(placesWord(2, null, 1), "2 places · 1 subthread");
});

test("the hint names the places only when a heavy subthread makes them differ from the subthreads", () => {
  assert.equal(threadsHint(2, 4, 0, 3), "3 of 4 places · 2 subthreads");
  assert.equal(threadsHint(2, 4, 1, 3), "3 of 4 places · 2 subthreads · 1 main thread outside the limit");
  assert.equal(threadsHint(2, 4, 1, 2), "2 of 4 subthreads running · 1 main thread outside the limit");
});

test("a family's count reads as places used of its share, also above the share", () => {
  const family = { threadId: "thr_m1", title: "Main", priority: "normal", running: 3, share: 2, waiting: 0, mainRunning: true };
  assert.equal(familyCaption(family), "3 of 2");
  assert.equal(familyLine(family), "  normal      3 of 2  Main (thr_m1)");
  const lines = describeLimit(status(), [], clock, [family]);
  assert.ok(lines.includes("Main threads by priority (places used of the share):"));
  assert.ok(lines.includes("  normal      3 of 2  Main (thr_m1)"));
});
