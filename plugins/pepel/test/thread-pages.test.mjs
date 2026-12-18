import assert from "node:assert/strict";
import { test } from "node:test";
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
