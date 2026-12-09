// Review of small slice 16.2, item 3: two runs of the ECB history started at the same instant — the one recorded last is
// the latest, not the one with the greater random id.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openEcbRuns } from "../../src/adapters/bb/spain-tax/ecb-rates.ts";

const run = (id: string, through: string) => ({ id, trigger: "auto" as const, day: "2026-11-25", until: "2026-11-25", startedAt: "2026-11-25T18:00:00.000Z",
  finishedAt: "2026-11-25T18:00:00.000Z", received: 1, left: 0, error: null, coverage: { USD: { from: "2021-11-25", through } } });

test("две загрузки с одинаковым временем старта: последней считается записанная позже", () => {
  for (const [first, second] of [["ffffffff", "00000000"], ["00000000", "ffffffff"]]) {
    const db = new DatabaseSync(":memory:");
    const runs = openEcbRuns(db as never);
    runs.record(run(first, "2026-11-24"));
    runs.record(run(second, "2026-11-25"));
    assert.equal(runs.last()?.id, second);
    db.close();
  }
});
