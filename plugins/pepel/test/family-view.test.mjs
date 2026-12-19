import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFamilies } from "../src/core/family-view.ts";

const ROOTS = { s1: "m1", s2: "m1", w1: "m2", s3: "m3", m1: "m1", m2: "m2", m3: "m3", m4: "m4" };
const rootOf = (id) => ROOTS[id];
const TITLES = { m1: "Alpha", m2: "Beta", m3: "Gamma", m4: "Delta" };
const titleOf = (id) => TITLES[id] ?? null;
const MAIN = new Set(["m1", "m2", "m3", "m4"]);
const base = { limit: 4, rootOf, isMainThread: (id) => MAIN.has(id), titleOf, priorityOf: () => "normal", runningIds: new Set(["s1", "s2", "s3"]) };

test("shares come from the active families; a main thread without subthreads is listed with zeros", () => {
  const families = buildFamilies({
    ...base,
    running: [{ id: "s1" }, { id: "s2" }],
    mains: [{ id: "m4" }],
    waiting: ["w1"],
  });
  assert.deepEqual(families, [
    { threadId: "m1", title: "Alpha", priority: "normal", running: 2, share: 2, waiting: 0, mainRunning: false, settable: true },
    { threadId: "m2", title: "Beta", priority: "normal", running: 0, share: 2, waiting: 1, mainRunning: false, settable: true },
    { threadId: "m4", title: "Delta", priority: "normal", running: 0, share: 0, waiting: 0, mainRunning: true, settable: true },
  ]);
});

test("a running main thread that has subthreads appears once, with the real numbers", () => {
  const families = buildFamilies({ ...base, running: [{ id: "s1" }], mains: [{ id: "m1" }], waiting: [] });
  assert.deepEqual(families, [{ threadId: "m1", title: "Alpha", priority: "normal", running: 1, share: 4, waiting: 0, mainRunning: true, settable: true }]);
});

test("rows are ordered by priority, then title; a thread that is running is not counted as waiting", () => {
  const priorities = { m3: "high", m2: "background" };
  const families = buildFamilies({
    ...base,
    priorityOf: (root) => priorities[root] ?? "normal",
    running: [{ id: "s1" }, { id: "s3" }],
    mains: [],
    waiting: ["w1", "s3"],
  });
  assert.deepEqual(
    families.map((f) => [f.threadId, f.priority, f.running, f.share, f.waiting]),
    [["m3", "high", 1, 3, 0], ["m1", "normal", 1, 1, 0], ["m2", "background", 0, 0, 1]],
  );
});

test("a thread whose root is unknown is left out; without a limit every share is 0", () => {
  const families = buildFamilies({ ...base, limit: null, running: [{ id: "x1" }, { id: "s1" }], mains: [], waiting: ["x2"] });
  assert.deepEqual(families, [{ threadId: "m1", title: "Alpha", priority: "normal", running: 1, share: 0, waiting: 0, mainRunning: false, settable: true }]);
});

test("mainRunning is true only for a root that is itself a running main thread", () => {
  const families = buildFamilies({
    ...base,
    running: [{ id: "s1" }, { id: "s3" }],
    mains: [{ id: "m1" }],
    waiting: [],
  });
  assert.deepEqual(families.map((f) => [f.threadId, f.mainRunning]), [["m1", true], ["m3", false]]);
});

test("a root that is not a known main thread is listed but its priority cannot be set", () => {
  const families = buildFamilies({ ...base, rootOf: (id) => (id === "o1" ? "o0" : ROOTS[id]), running: [{ id: "o1" }, { id: "s1" }], mains: [], waiting: [] });
  assert.deepEqual(families.map((f) => [f.threadId, f.settable]), [["m1", true], ["o0", false]]);
});

test("a family's running count is the sum of its subthreads' weights", () => {
  const families = buildFamilies({
    ...base,
    running: [{ id: "s1" }, { id: "s2" }, { id: "s3" }],
    weightOf: (id) => (id === "s1" ? 2 : 1),
    mains: [],
    waiting: [],
  });
  assert.deepEqual(families.map((family) => [family.threadId, family.running, family.share]), [["m1", 3, 2], ["m3", 1, 2]]);
});
