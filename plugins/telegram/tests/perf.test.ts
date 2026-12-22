import { expect, test } from "vitest";
import { createHistogram, createPerfStats, formatPerfReport, millisecondBounds } from "../src/core/perf.ts";

function summary(values: number[]) {
  const histogram = createHistogram(millisecondBounds);
  for (const value of values) histogram.add(value);
  return histogram.summary();
}

test("an empty sample has no quantiles", () => {
  expect(summary([])).toEqual({ n: 0, median: null, p95: null, max: null });
});

test("a value on a bucket edge stays in that bucket and the next one up moves on", () => {
  expect(summary([10, 10, 100])).toEqual({ n: 3, median: 10, p95: 100, max: 100 });
  expect(summary([10.1, 10.1, 100])).toEqual({ n: 3, median: 15, p95: 100, max: 100 });
});

test("p95 takes the nearest rank and never exceeds the observed maximum", () => {
  expect(summary([...Array<number>(19).fill(1), 500])).toEqual({ n: 20, median: 1, p95: 1, max: 500 });
  expect(summary([...Array<number>(94).fill(4), ...Array<number>(6).fill(70)]))
    .toEqual({ n: 100, median: 5, p95: 70, max: 70 });
});

test("values beyond the last edge report the maximum and invalid values are ignored", () => {
  expect(summary([40_000])).toEqual({ n: 1, median: 40_000, p95: 40_000, max: 40_000 });
  expect(summary([-1, Number.NaN, Number.POSITIVE_INFINITY])).toEqual({ n: 0, median: null, p95: null, max: null });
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
      "rpc.history": { n: 1, median: 8, p95: 8, max: 8 },
      "switch.total": { n: 1, median: 30, p95: 30, max: 30 },
      "tdlib.getChatHistory": { n: 1, median: 3, p95: 3, max: 3 },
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
    "stage  n  median  p95  max",
    "bridge.node.bytes  1  100  100  100",
    "switch.frame  1  8  8  8",
    "tdlib.getChat  unanswered: timeouts 1, cancelled 0",
    "python bridge: events 0, json.loads 0 ms, print 0 ms",
    "",
  ].join("\n"));
});
