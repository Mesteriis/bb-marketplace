import { expect, test } from "vitest";
import { createHistogram, createPerfStats, formatPerfReport, millisecondBounds } from "../src/core/perf.ts";

function summary(values: number[]) {
  const histogram = createHistogram(millisecondBounds);
  for (const value of values) histogram.add(value);
  return histogram.summary();
}

test("an empty sample has no quantiles", () => {
  expect(summary([])).toEqual({ n: 0, median: null, p95: null, max: null, sum: 0 });
});

test.each([
  [101, 101, 106.05], [121, 121, 127.05], [125.5, 125.5, 131.775], [149.5, 149.5, 156.975],
])("a quantile of %s ms never understates it and overstates it by at most 5%%", (value, low, high) => {
  // Two samples above the value keep the observed maximum from capping the median.
  const { median } = summary([value, value, value, 1_000]);
  expect(median).toBeGreaterThanOrEqual(low);
  expect(median).toBeLessThanOrEqual(high);
});

test("resolves hundredths of a millisecond and keeps the exact sum and maximum", () => {
  const { n, median, p95, max, sum } = summary([...Array<number>(999).fill(0.01), 4]);
  expect(n).toBe(1000);
  expect(median).toBeGreaterThanOrEqual(0.01);
  expect(median).toBeLessThanOrEqual(0.0105);
  expect(p95).toBeLessThanOrEqual(0.0105);
  expect(max).toBe(4);
  expect(sum).toBe(13.99);
});

test.each([60, 150, 230, 360])("the %s ms threshold is a bucket edge", (threshold) => {
  expect(summary([threshold, threshold, threshold, 1_000]).median).toBe(threshold);
  expect(summary([threshold + 0.01, threshold + 0.01, threshold + 0.01, 1_000]).median).toBeGreaterThan(threshold);
});

test("values beyond the last edge report the maximum and invalid values are ignored", () => {
  expect(summary([700_000])).toEqual({ n: 1, median: 700_000, p95: 700_000, max: 700_000, sum: 700_000 });
  expect(summary([-1, Number.NaN, Number.POSITIVE_INFINITY])).toEqual({ n: 0, median: null, p95: null, max: null, sum: 0 });
});

test("the report only holds known stage and method names", () => {
  const stats = createPerfStats(["history"]);
  stats.stage("switch.total", 30);
  stats.rpc("history", 8);
  stats.rpc("Fixture chat title", 8);
  stats.tdlib("getChatHistory", 3);
  stats.tdlib("Secret chat 42", 3);
  stats.tdlib("-1001234", 3);
  stats.python(5, 1.5, 0.5);
  stats.python(5, 1, 0.25);
  stats.unanswered("getChat", "timeout");
  stats.unanswered("getChat", "timeout");
  stats.unanswered("getChat", "cancelled");
  stats.unanswered("Secret chat 42", "timeout");
  expect(stats.report()).toEqual({
    stages: {
      "rpc.history": { n: 1, median: 8, p95: 8, max: 8, sum: 8 },
      "switch.total": { n: 1, median: 30, p95: 30, max: 30, sum: 30 },
      "tdlib.getChatHistory": { n: 1, median: 3, p95: 3, max: 3, sum: 3 },
    },
    unanswered: { "tdlib.getChat": { timeouts: 2, cancelled: 1 } },
    python: { events: 10, loadsMs: 2.5, printMs: 0.75 },
  });
  stats.reset();
  expect(stats.report()).toEqual({ stages: {}, unanswered: {}, python: { events: 0, loadsMs: 0, printMs: 0 } });
});

test("the text form has one line per stage", () => {
  const stats = createPerfStats([]);
  stats.stage("bridge.node.bytes", 100);
  stats.stage("switch.frame", 8);
  stats.unanswered("getChat", "timeout");
  expect(formatPerfReport(stats.report())).toBe([
    "stage  n  median  p95  max  sum",
    "bridge.node.bytes  1  100  100  100  100",
    "switch.frame  1  8  8  8  8",
    "tdlib.getChat  unanswered: timeouts 1, cancelled 0",
    "python bridge: events 0, json.loads 0 ms, print 0 ms",
    "",
  ].join("\n"));
});
