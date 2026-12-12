// «Диагностика» in the settings: the calls from the longest down, their times in words a person reads.
import assert from "node:assert/strict";
import { test } from "node:test";
import { diagnosticRows, durationText } from "../../src/ui/settings/diagnostics-model.ts";

const nb = " ";

test("a time is said in milliseconds, from a second on in seconds with one decimal", () => {
  assert.equal(durationText(0), `0${nb}мс`);
  assert.equal(durationText(999), `999${nb}мс`);
  assert.equal(durationText(1000), `1,0${nb}с`);
  assert.equal(durationText(19_754), `19,8${nb}с`);
});

test("a row: the name, how many times, the average, the longest, the last and the failed ones", () => {
  assert.deepEqual(diagnosticRows([
    { name: "фон: zenmoney-sync", count: 3, totalMs: 21_000, maxMs: 19_754, lastMs: 600, lastAt: "2026-12-12T10:00:00.000Z", failed: 1 },
    { name: "forecast.view", count: 4, totalMs: 622, maxMs: 310, lastMs: 2, lastAt: "2026-12-12T10:00:05.000Z", failed: 0 },
  ]), [
    { id: "фон: zenmoney-sync", name: "фон: zenmoney-sync", count: "3", average: `7,0${nb}с`, max: `19,8${nb}с`, last: `600${nb}мс`, failed: "1" },
    { id: "forecast.view", name: "forecast.view", count: "4", average: `156${nb}мс`, max: `310${nb}мс`, last: `2${nb}мс`, failed: "—" },
  ]);
});

test("the thirty longest are shown, in the order they came in", () => {
  const rows = Array.from({ length: 40 }, (_, index) => ({ name: `call.${index}`, count: 1, totalMs: 40 - index, maxMs: 40 - index, lastMs: 40 - index,
    lastAt: "2026-12-12T10:00:00.000Z", failed: 0 }));
  const shown = diagnosticRows(rows);
  assert.equal(shown.length, 30);
  assert.deepEqual([shown[0].name, shown[29].name], ["call.0", "call.29"]);
});
