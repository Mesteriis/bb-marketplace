import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { meetingsSource } from "../../src/adapters/bb/meetings/source.ts";

const at = (value: string) => Date.parse(value);

// 30 pages of 200 synthetic meetings, newest first, one every hour back from 2026-11-30.
function pages() {
  const newest = at("2026-11-30T12:00:00Z");
  return Array.from({ length: 30 }, (_, page) => Array.from({ length: 200 }, (_, index) => {
    const createdAt = newest - (page * 200 + index) * 3_600_000;
    return { id: `m-${page}-${index}`, title: "Синтетика", createdAt, recordingStartedAt: createdAt + 60_000,
      endedAt: createdAt + 660_000, durationSec: 600 };
  }));
}

function source(t: import("node:test").TestContext, maxPages?: number) {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const data = pages();
  let requests = 0;
  harness.sdk.stub("plugins.callRpc", ({ input }: { input: { before: number | null } }) => {
    requests++;
    const index = input.before === null ? 0 : data.findIndex(page => page[0].createdAt < input.before!);
    return { meetings: data[index], nextBefore: index + 1 < data.length ? data[index][199].createdAt : null };
  });
  return { meetings: meetingsSource(bb.sdk.plugins, maxPages === undefined ? {} : { maxPages }), requests: () => requests };
}

test("давний месяц читается дальше 20 страниц, до начала месяца", async t => {
  const { meetings, requests } = source(t);
  // 5000 hours back: the 26th page holds the oldest wanted meeting.
  const since = at("2026-11-30T12:00:00Z") - 25 * 200 * 3_600_000;
  const result = await meetings.recordings(since);
  assert.deepEqual([result.complete, result.problem, requests(), result.recordings.length], [true, null, 26, 5001]);
});

test("предохранитель по числу страниц срабатывает и сообщает причину", async t => {
  const { meetings, requests } = source(t, 5);
  const result = await meetings.recordings(at("2025-01-01T00:00:00Z"));
  assert.deepEqual([result.complete, result.problem, requests(), result.recordings.length],
    [false, "Плагин встреч: список встреч слишком длинный, записи старше прочитанных не показаны.", 5, 1000]);
});
