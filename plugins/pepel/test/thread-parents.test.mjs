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
