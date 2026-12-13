// «С прошлого визита» (docs/specs/2026-12-13-ui-since-visit-design.md): when a visit begins and what changed since
// the one before.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { VisitSnapshot } from "../../src/core/visits/contract.ts";
import { dismissVisit, openVisit, visitChanges } from "../../src/core/visits/model.ts";

const seen = (at: string, change: Partial<VisitSnapshot> = {}): VisitSnapshot => ({
  at, operations: 100,
  figures: [{ id: "free:ES", minor: "120000", currency: "EUR" }, { id: "free:RU", minor: "5000000", currency: "RUB" }, { id: "forecast:ES", minor: "300000", currency: "EUR" }],
  counts: [{ id: "transfers", count: 3 }, { id: "radar", count: 0 }],
  ...change,
});

test("the first opening has nothing to compare with; what was seen is kept", () => {
  const first = seen("2026-12-12T18:00:00.000Z");
  assert.deepEqual(openVisit(null, first), { baseline: null, latest: first });
  assert.deepEqual(visitChanges(null, first), []);
});

test("an opening within half an hour is the same visit: what it is compared with stays", () => {
  const before = seen("2026-12-12T09:00:00.000Z"), first = seen("2026-12-12T18:00:00.000Z"), again = seen("2026-12-12T18:30:00.000Z", { operations: 101 });
  assert.deepEqual(openVisit({ baseline: before, latest: first }, again), { baseline: before, latest: again });
});

test("an opening after more than half an hour is a new visit: it is compared with what was seen last", () => {
  const before = seen("2026-12-12T09:00:00.000Z"), last = seen("2026-12-12T18:00:00.000Z"), now = seen("2026-12-12T18:30:00.001Z");
  assert.deepEqual(openVisit({ baseline: before, latest: last }, now), { baseline: last, latest: now });
  // A clock that went back begins no visit.
  const earlier = seen("2026-12-12T17:00:00.000Z");
  assert.deepEqual(openVisit({ baseline: before, latest: last }, earlier), { baseline: before, latest: earlier });
});

test("hidden changes stay hidden until the next visit", () => {
  const before = seen("2026-12-12T09:00:00.000Z"), last = seen("2026-12-12T18:00:00.000Z");
  const hidden = dismissVisit({ baseline: before, latest: last });
  assert.deepEqual(hidden, { baseline: null, latest: last });
  const soon = seen("2026-12-12T18:10:00.000Z"), later = seen("2026-12-13T08:00:00.000Z");
  assert.deepEqual(openVisit(hidden, soon).baseline, null);
  assert.deepEqual(openVisit(openVisit(hidden, soon), later).baseline, soon);
});

test("what changed: the figures that moved, the new operations, the counts that moved — in the screen's order", () => {
  const before = seen("2026-12-12T09:00:00.000Z");
  const now = seen("2026-12-13T08:00:00.000Z", {
    operations: 112,
    figures: [{ id: "free:ES", minor: "154000", currency: "EUR" }, { id: "free:RU", minor: "5000000", currency: "RUB" }, { id: "forecast:ES", minor: "-20000", currency: "EUR" }],
    counts: [{ id: "radar", count: 1 }, { id: "transfers", count: 1 }],
  });
  assert.deepEqual(visitChanges(before, now), [
    { kind: "figure", id: "free:ES", currency: "EUR", beforeMinor: "120000", afterMinor: "154000", deltaMinor: "34000" },
    { kind: "figure", id: "forecast:ES", currency: "EUR", beforeMinor: "300000", afterMinor: "-20000", deltaMinor: "-320000" },
    { kind: "count", id: "operations", before: 100, after: 112, delta: 12 },
    { kind: "count", id: "transfers", before: 3, after: 1, delta: -2 },
    { kind: "count", id: "radar", before: 0, after: 1, delta: 1 },
  ]);
  assert.deepEqual(visitChanges(before, seen("2026-12-13T08:00:00.000Z")), []);
});

test("a figure or a count read on one side only is not compared; nor are sums of different currencies", () => {
  const before = seen("2026-12-12T09:00:00.000Z", { figures: [{ id: "free:ES", minor: "120000", currency: "EUR" }, { id: "accounts:RU", minor: "100", currency: "RUB" }], counts: [{ id: "zenmoney", count: 2 }] });
  const now = seen("2026-12-13T08:00:00.000Z", { figures: [{ id: "free:ES", minor: "130000", currency: "USD" }, { id: "accounts:ES", minor: "5", currency: "EUR" }], counts: [{ id: "periods", count: 4 }] });
  assert.deepEqual(visitChanges(before, now), []);
});

test("sums beyond a double's precision are subtracted exactly", () => {
  const before = seen("2026-12-12T09:00:00.000Z", { figures: [{ id: "free:RU", minor: "900719925474099300", currency: "RUB" }] });
  const now = seen("2026-12-13T08:00:00.000Z", { figures: [{ id: "free:RU", minor: "900719925474099301", currency: "RUB" }] });
  assert.deepEqual(visitChanges(before, now).map(row => row.kind === "figure" && row.deltaMinor), ["1"]);
});

test("the forecast is a rolling window: its end is compared only for the same month", () => {
  const before = seen("2026-11-30T18:00:00.000Z", { figures: [{ id: "forecast:ES", minor: "300000", currency: "EUR", month: "2027-01" }] });
  const next = seen("2026-12-01T08:00:00.000Z", { figures: [{ id: "forecast:ES", minor: "250000", currency: "EUR", month: "2027-02" }] });
  assert.deepEqual(visitChanges(before, next), []);
  const same = seen("2026-11-30T22:00:00.000Z", { figures: [{ id: "forecast:ES", minor: "250000", currency: "EUR", month: "2027-01" }] });
  assert.deepEqual(visitChanges(before, same), [{ kind: "figure", id: "forecast:ES", currency: "EUR", beforeMinor: "300000", afterMinor: "250000", deltaMinor: "-50000" }]);
});
