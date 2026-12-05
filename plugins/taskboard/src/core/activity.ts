// Real working time of a run's agent thread. The BB adapter feeds thread
// active / idle events in; completion sums the merged intervals, so waiting for
// the owner and overlapping spans are never counted.
import type { Clock, LifecycleStore } from "./ports.ts";

export interface ClosedInterval {
  startedAtIso: string;
  endedAtIso: string;
}

/** Seconds covered by the union of the intervals (overlaps counted once). */
export function unionSeconds(intervals: readonly ClosedInterval[]): number {
  const spans: Array<[number, number]> = [];
  for (const interval of intervals) {
    const start = Date.parse(interval.startedAtIso);
    const end = Date.parse(interval.endedAtIso);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) spans.push([start, end]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  let totalMs = 0;
  let currentStart = 0;
  let currentEnd = 0;
  let open = false;
  for (const [start, end] of spans) {
    if (!open) { currentStart = start; currentEnd = end; open = true; continue; }
    if (start <= currentEnd) { currentEnd = Math.max(currentEnd, end); continue; }
    totalMs += currentEnd - currentStart;
    currentStart = start;
    currentEnd = end;
  }
  if (open) totalMs += currentEnd - currentStart;
  return Math.round(totalMs / 1000);
}

export interface ActivityDeps {
  lifecycle: LifecycleStore;
  clock: Clock;
}

/** A thread started working: opens an interval for its active run, if any. */
export function markThreadActive(threadId: string, deps: ActivityDeps): void {
  const run = deps.lifecycle.getRunByThread(threadId);
  if (run === null || run.state !== "active") return;
  deps.lifecycle.openActivity(run.id, deps.clock.now().toISOString());
}

/** A thread stopped working (idle or failed): closes the open interval. */
export function markThreadIdle(threadId: string, deps: ActivityDeps): void {
  const run = deps.lifecycle.getRunByThread(threadId);
  if (run === null || run.state !== "active") return;
  deps.lifecycle.closeActivity(run.id, deps.clock.now().toISOString());
}

/** Working seconds of a run after closing any open interval at `nowIso`; null when nothing was recorded. */
export function closeAndSumActivity(runId: string, nowIso: string, lifecycle: LifecycleStore): number | null {
  lifecycle.closeActivity(runId, nowIso);
  const intervals = lifecycle.listActivity(runId);
  if (intervals.length === 0) return null;
  return unionSeconds(intervals.flatMap((interval) => (interval.endedAtIso === null ? [] : [{ startedAtIso: interval.startedAtIso, endedAtIso: interval.endedAtIso }])));
}
