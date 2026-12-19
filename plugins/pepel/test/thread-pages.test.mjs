import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createRecentRead, listAllPages } from "../src/adapters/bb/thread-pages.ts";

test("listAllPages reads page after page until a short page", async () => {
  const calls = [];
  const items = Array.from({ length: 450 }, (_, i) => i);
  const all = await listAllPages(async (offset, limit) => {
    calls.push([offset, limit]);
    return items.slice(offset, offset + limit);
  });
  assert.equal(all.length, 450);
  assert.deepEqual(calls, [[0, 200], [200, 200], [400, 200]]);
});

test("listAllPages stops after 50 pages", async () => {
  let calls = 0;
  const all = await listAllPages(async (_offset, limit) => {
    calls += 1;
    return Array.from({ length: limit }, () => 0);
  });
  assert.deepEqual([calls, all.length], [50, 10_000]);
});

test("listAllPages passes an error on, and a page that is not a list ends the read", async () => {
  await assert.rejects(listAllPages(async () => { throw new Error("HTTP 503"); }), /HTTP 503/);
  assert.deepEqual(await listAllPages(async () => null), []);
});

test("a read made within the window is reused, one after it lists again", async () => {
  let now = 10_000;
  let reads = 0;
  const read = createRecentRead(async () => ++reads, () => now, 2000);
  assert.deepEqual([await read(), await read()], [1, 1]);
  now = 11_999;
  assert.equal(await read(), 1);
  now = 12_000;
  assert.equal(await read(), 2);
});

test("callers during a read share it, and a failed read is not kept", async () => {
  let reads = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const read = createRecentRead(async () => { reads += 1; await gate; return reads; }, () => 0, 2000);
  const both = Promise.all([read(), read()]);
  release();
  assert.deepEqual(await both, [1, 1]);
  let fail = true;
  const flaky = createRecentRead(async () => { if (fail) throw new Error("HTTP 503"); return "ok"; }, () => 0, 2000);
  await assert.rejects(flaky(), /HTTP 503/);
  fail = false;
  assert.equal(await flaky(), "ok");
});

test("a read that never answers rejects its callers after the deadline, and the next call reads again", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let reads = 0;
    const read = createRecentRead(() => { reads += 1; return reads === 1 ? new Promise(() => {}) : Promise.resolve("second"); }, () => 0, 2000, 5000);
    const first = read();
    const second = read();
    assert.equal(reads, 1, "the second caller shares the read in flight");
    const failures = Promise.allSettled([first, second]);
    mock.timers.tick(4999);
    mock.timers.tick(1);
    const settled = await failures;
    assert.deepEqual(settled.map((entry) => entry.status), ["rejected", "rejected"]);
    assert.equal(await read(), "second");
    assert.equal(reads, 2);
  } finally {
    mock.timers.reset();
  }
});

test("a rejected read is not reused", async () => {
  let reads = 0;
  const read = createRecentRead(async () => { reads += 1; if (reads === 1) throw new Error("HTTP 503"); return reads; }, () => 0, 2000, 5000);
  await assert.rejects(read(), /HTTP 503/);
  assert.equal(await read(), 2);
});

test("invalidate makes the next call read again, and a read in flight before it is not handed to later callers", async () => {
  let reads = 0;
  const releases = [];
  const read = createRecentRead(() => { reads += 1; const n = reads; return new Promise((resolve) => releases.push(() => resolve(n))); }, () => 0, 2000, 5000);
  const early = read();
  read.invalidate();
  const late = read();
  assert.equal(reads, 2);
  releases[1]();
  releases[0]();
  assert.deepEqual([await early, await late], [1, 2]);
  assert.equal(await read(), 2, "the late read is the one kept");
  read.invalidate();
  releases.length = 0;
  const again = read();
  releases[0]();
  assert.equal(await again, 3);
});

test("readAllPages says whether the whole list was read", async () => {
  const { readAllPages } = await import("../src/adapters/bb/thread-pages.ts");
  const items = Array.from({ length: 250 }, (_, i) => i);
  const whole = await readAllPages(async (offset, limit) => items.slice(offset, offset + limit));
  assert.deepEqual([whole.items.length, whole.complete], [250, true]);
  const notList = await readAllPages(async (offset, limit) => (offset === 0 ? items.slice(0, limit) : null));
  assert.deepEqual([notList.items.length, notList.complete], [200, false]);
  const capped = await readAllPages(async (_offset, limit) => Array.from({ length: limit }, () => 0));
  assert.deepEqual([capped.items.length, capped.complete], [10_000, false]);
});
