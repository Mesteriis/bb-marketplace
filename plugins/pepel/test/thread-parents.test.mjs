import assert from "node:assert/strict";
import { test } from "node:test";
import { createThreadParents } from "../src/adapters/bb/thread-parents.ts";

const LIST = [
  { id: "thr_m", parentThreadId: null },
  { id: "thr_s", parentThreadId: "thr_m" },
];

function make(list) {
  const warnings = [];
  const parents = createThreadParents({ list, warn: (m) => warnings.push(m) });
  return { parents, warnings };
}

test("seed fills the directory from the thread list", async () => {
  const { parents } = make(async () => LIST);
  await parents.seed();
  assert.equal(parents.parentOf("thr_m"), null);
  assert.equal(parents.parentOf("thr_s"), "thr_m");
  assert.equal(parents.parentOf("thr_x"), undefined);
  assert.equal(parents.hasChildren("thr_m"), true);
  assert.equal(parents.hasChildren("thr_s"), false);
});

test("note re-parents a thread", async () => {
  const { parents } = make(async () => LIST);
  await parents.seed();
  parents.note({ id: "thr_s", parentThreadId: "thr_n" });
  assert.equal(parents.hasChildren("thr_m"), false);
  assert.equal(parents.hasChildren("thr_n"), true);
});

test("forget removes a thread", async () => {
  const { parents } = make(async () => LIST);
  await parents.seed();
  parents.note({ id: "thr_s", parentThreadId: "thr_n" });
  parents.forget("thr_s");
  assert.equal(parents.parentOf("thr_s"), undefined);
  assert.equal(parents.hasChildren("thr_n"), false);
});

test("a failing list keeps earlier entries, warns once and does not throw", async () => {
  const { parents, warnings } = make(async () => {
    throw new Error("boom");
  });
  parents.note({ id: "thr_s", parentThreadId: "thr_m" });
  await parents.seed();
  assert.equal(parents.parentOf("thr_s"), "thr_m");
  assert.equal(warnings.length, 1);
});

test("a note that arrives while the list is in flight wins over the older list answer", async () => {
  let release;
  const { parents } = make(() => new Promise((resolve) => { release = resolve; }));
  const seeding = parents.seed();
  parents.note({ id: "thr_s", parentThreadId: "thr_n" });
  release(LIST);
  await seeding;
  assert.equal(parents.parentOf("thr_s"), "thr_n");
  assert.equal(parents.parentOf("thr_m"), null);
});

test("a thread forgotten while the list is in flight stays unknown", async () => {
  let release;
  const { parents } = make(() => new Promise((resolve) => { release = resolve; }));
  const seeding = parents.seed();
  parents.forget("thr_s");
  release(LIST);
  await seeding;
  assert.equal(parents.parentOf("thr_s"), undefined);
});

test("rootOf walks to the topmost known ancestor", async () => {
  const { parents } = make(async () => [
    { id: "thr_m", parentThreadId: null },
    { id: "thr_s", parentThreadId: "thr_m" },
    { id: "thr_t", parentThreadId: "thr_s" },
    { id: "thr_q", parentThreadId: "thr_missing" },
  ]);
  await parents.seed();
  assert.equal(parents.rootOf("thr_t"), "thr_m");
  assert.equal(parents.rootOf("thr_m"), "thr_m");
  assert.equal(parents.rootOf("thr_x"), undefined);
  assert.equal(parents.rootOf("thr_q"), "thr_q");
});

test("rootOf stops on a cycle", async () => {
  const { parents } = make(async () => [
    { id: "thr_a", parentThreadId: "thr_b" },
    { id: "thr_b", parentThreadId: "thr_a" },
  ]);
  await parents.seed();
  assert.equal(typeof parents.rootOf("thr_a"), "string");
});

test("rootOf stops on a chain deeper than 32 steps", async () => {
  const list = [{ id: "t0", parentThreadId: null }];
  for (let i = 1; i <= 40; i++) list.push({ id: `t${i}`, parentThreadId: `t${i - 1}` });
  const { parents } = make(async () => list);
  await parents.seed();
  assert.equal(typeof parents.rootOf("t40"), "string");
});
