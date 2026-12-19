import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSlots, markLabel, scaleLabel, pillLayout, scaleMarks, stepTarget, parseLimitDraft } from "../src/core/slots.ts";

const t = (n) => ({ threadId: `thr_${n}`, title: `T${n}` });

test("running threads take numbered places and the rest of the limit is free", () => {
  const slots = buildSlots(4, [t(1), t(2)]);
  assert.deepEqual(slots.rows, [
    { slot: 1, threadId: "thr_1", title: "T1", over: false },
    { slot: 2, threadId: "thr_2", title: "T2", over: false },
  ]);
  assert.deepEqual([slots.occupied, slots.free, slots.freeShown, slots.freeHidden, slots.over], [2, 2, 2, 0, 0]);
});

test("only two free places are drawn; the others are counted", () => {
  const slots = buildSlots(12, [t(1)]);
  assert.deepEqual([slots.free, slots.freeShown, slots.freeHidden], [11, 2, 9]);
  const full = buildSlots(2, [t(1), t(2)]);
  assert.deepEqual([full.free, full.freeShown, full.freeHidden], [0, 0, 0]);
});

test("threads still running above a lowered limit are marked as over it", () => {
  const slots = buildSlots(2, [t(1), t(2), t(3)]);
  assert.deepEqual(slots.rows.map((row) => [row.slot, row.over]), [[1, false], [2, false], [3, true]]);
  assert.deepEqual([slots.occupied, slots.free, slots.over], [3, 0, 1]);
  const paused = buildSlots(0, [t(1)]);
  assert.deepEqual([paused.rows[0].over, paused.free, paused.over], [true, 0, 1]);
});

test("without a readable limit the running threads are listed and nothing is called free or over", () => {
  const slots = buildSlots(null, [t(1), t(2)]);
  assert.deepEqual(slots.rows.map((row) => row.over), [false, false]);
  assert.deepEqual([slots.occupied, slots.free, slots.freeShown, slots.over], [2, 0, 0, 0]);
  assert.deepEqual(buildSlots(4, []).rows, []);
});

test("the scale places the limit and the rule's bounds along the host's automatic limit", () => {
  assert.deepEqual(scaleMarks({ limit: 4, min: 2, max: 12, automatic: 18 }), {
    fill: 22.2,
    marks: [{ value: 2, at: 11.1, kind: "min" }, { value: 12, at: 66.7, kind: "max" }, { value: 18, at: 100, kind: "automatic" }],
  });
  assert.deepEqual(scaleMarks({ limit: 18, min: 2, max: 12, automatic: 18 }).fill, 100);
  assert.deepEqual(scaleMarks({ limit: 25, min: 2, max: 12, automatic: 18 }).fill, 100);
});

test("bounds outside the host's limit, or equal to it, are not drawn twice", () => {
  assert.deepEqual(scaleMarks({ limit: 4, min: 2, max: 18, automatic: 18 }).marks, [{ value: 2, at: 11.1, kind: "min" }, { value: 18, at: 100, kind: "automatic" }]);
  assert.deepEqual(scaleMarks({ limit: 4, min: 0, max: 30, automatic: 18 }).marks, [{ value: 18, at: 100, kind: "automatic" }]);
  assert.equal(scaleMarks({ limit: null, min: 2, max: 12, automatic: 18 }), null);
  assert.equal(scaleMarks({ limit: 4, min: 2, max: 12, automatic: null }), null);
  assert.equal(scaleMarks({ limit: 4, min: 2, max: 12, automatic: 0 }), null);
});

test("a step moves the limit by one within 0 and the host's automatic limit", () => {
  assert.equal(stepTarget(4, 1, 18), 5);
  assert.equal(stepTarget(4, -1, 18), 3);
  assert.equal(stepTarget(0, -1, 18), null);
  assert.equal(stepTarget(18, 1, 18), null);
  assert.equal(stepTarget(20, -1, 18), 18, "above the host's limit: a step down lands on it");
  assert.equal(stepTarget(null, 1, 18), null);
  assert.equal(stepTarget(4, 1, null), null);
});

test("the footer pill sheds the flame, then falls back to plain text, as the row narrows", () => {
  assert.equal(pillLayout(140), "full");
  assert.equal(pillLayout(118), "full");
  assert.equal(pillLayout(117), "compact");
  assert.equal(pillLayout(99), "compact");
  assert.equal(pillLayout(98), "text");
  assert.equal(pillLayout(Number.POSITIVE_INFINITY), "full");
});

test("the host's ceiling is marked on the scale when it is below the automatic limit", () => {
  assert.deepEqual(scaleMarks({ limit: 6, min: 2, max: 12, automatic: 18, ceiling: 18 }), {
    fill: 33.3,
    marks: [{ value: 2, at: 11.1, kind: "min" }, { value: 12, at: 66.7, kind: "max" }, { value: 18, at: 100, kind: "automatic" }],
  });
  assert.ok(scaleMarks({ limit: 6, min: 2, max: 12, automatic: 18, ceiling: 9 }).marks.some((mark) => mark.value === 9 && mark.at === 50 && mark.kind === "ceiling"));
  assert.deepEqual(scaleMarks({ limit: 6, min: 2, max: 12, automatic: 18, ceiling: null }).marks, [
    { value: 2, at: 11.1, kind: "min" }, { value: 12, at: 66.7, kind: "max" }, { value: 18, at: 100, kind: "automatic" },
  ]);
  assert.deepEqual(scaleMarks({ limit: 6, min: 2, max: 12, automatic: 18, ceiling: 12 }).marks, [
    { value: 2, at: 11.1, kind: "min" }, { value: 12, at: 66.7, kind: "max" }, { value: 18, at: 100, kind: "automatic" },
  ], "a ceiling equal to a bound is not drawn twice");
  assert.deepEqual(scaleMarks({ limit: 6, min: 2, max: 12, automatic: 18, ceiling: 25 }).marks.map((mark) => mark.value), [2, 12, 18]);
});

test("a ceiling of zero or less is not marked", () => {
  assert.deepEqual(scaleMarks({ limit: 6, min: 2, max: 12, automatic: 18, ceiling: 0 }).marks.map((mark) => mark.value), [2, 12, 18]);
});

test("each mark on the scale has a kind and a plain label", () => {
  assert.deepEqual(
    scaleMarks({ limit: 6, min: 2, max: 12, automatic: 18, ceiling: 9 }).marks.map((mark) => [mark.value, mark.kind]),
    [[2, "min"], [9, "ceiling"], [12, "max"], [18, "automatic"]],
  );
  assert.equal(markLabel("min"), "rule minimum");
  assert.equal(markLabel("max"), "rule maximum");
  assert.equal(markLabel("ceiling"), "host ceiling");
  assert.equal(markLabel("automatic"), "host automatic limit");
});

test("the scale's accessible name carries the limit and every mark", () => {
  const scale = scaleMarks({ limit: 6, min: 2, max: 12, automatic: 18, ceiling: 9 });
  assert.equal(
    scaleLabel(6, 18, scale.marks),
    "Limit 6 of 18; rule minimum 2, host ceiling 9, rule maximum 12, host automatic limit 18",
  );
});

test("a typed limit is a whole number from 0 to the host's automatic limit", () => {
  assert.equal(parseLimitDraft("7", 18), 7);
  assert.equal(parseLimitDraft("0", 18), 0);
  assert.equal(parseLimitDraft(" 4 ", 18), 4);
  assert.equal(parseLimitDraft("18", 18), 18);
  for (const draft of ["19", "-1", "2.5", "", "x"]) assert.equal(parseLimitDraft(draft, 18), null, draft);
  assert.equal(parseLimitDraft("4", null), null);
});

test("a heavy row takes two consecutive places and the free places are the limit minus the weights", () => {
  const slots = buildSlots(4, [{ ...t(1), weight: 2 }, { ...t(2), weight: 1 }]);
  assert.deepEqual(slots.rows, [
    { slot: 1, lastSlot: 2, weight: 2, threadId: "thr_1", title: "T1", over: false },
    { slot: 3, threadId: "thr_2", title: "T2", over: false },
  ]);
  assert.deepEqual([slots.occupied, slots.free, slots.freeShown, slots.over], [3, 1, 1, 0]);
});

test("a heavy row is over when its last place is above the limit", () => {
  const slots = buildSlots(2, [{ ...t(1), weight: 1 }, { ...t(2), weight: 2 }]);
  assert.deepEqual(slots.rows.map((row) => [row.slot, row.lastSlot ?? null, row.over]), [[1, null, false], [2, 3, true]]);
  assert.deepEqual([slots.occupied, slots.free, slots.over], [3, 0, 1]);
  const straddling = buildSlots(3, [{ ...t(1), weight: 1 }, { ...t(2), weight: 2 }]);
  assert.deepEqual(straddling.rows.map((row) => row.over), [false, false]);
  const edge = buildSlots(3, [{ ...t(1), weight: 2 }, { ...t(2), weight: 2 }]);
  assert.deepEqual(edge.rows.map((row) => [row.slot, row.lastSlot ?? null, row.over]), [[1, 2, false], [3, 4, true]]);
});

test("free places never go below zero with heavy rows over the limit", () => {
  assert.equal(buildSlots(2, [{ ...t(1), weight: 2 }, { ...t(2), weight: 2 }]).free, 0);
});
