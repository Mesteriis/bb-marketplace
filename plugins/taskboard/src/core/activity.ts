// Real working time of a run's agent thread. The BB adapter feeds thread
// active / idle events in; completion sums the merged intervals, so waiting for
// the owner and overlapping spans are never counted.
import type { Clock, LifecycleStore, ThreadActivityProbe } from "./ports.ts";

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

/** Recorded activity must start this close to the run's start to be trusted as complete. */
const ACTIVITY_START_TOLERANCE_MS = 120_000;

/**
 * Working seconds of a run, with an open interval counted up to `nowIso`.
 * Read-only. Null when nothing was recorded, or when the first recorded
 * interval begins well after the run did (the plugin was updated mid-run and
 * missed the start): the caller then falls back to elapsed time.
 */
export function sumActivity(run: { id: string; startedAtIso: string }, nowIso: string, lifecycle: LifecycleStore): number | null {
  const intervals = lifecycle.listActivity(run.id);
  if (intervals.length === 0) return null;
  const firstStart = Math.min(...intervals.map((interval) => Date.parse(interval.startedAtIso)));
  const runStart = Date.parse(run.startedAtIso);
  if (!Number.isFinite(firstStart) || !Number.isFinite(runStart) || firstStart - runStart > ACTIVITY_START_TOLERANCE_MS) return null;
  return unionSeconds(intervals.map((interval) => ({ startedAtIso: interval.startedAtIso, endedAtIso: interval.endedAtIso ?? nowIso })));
}

/**
 * Startup reconciliation: a restart can lose a thread's idle event, which would
 * leave its interval open while the thread waits for the owner. Close the
 * interval of every run that is no longer active, or whose thread the host says
 * is not working. An undetermined status leaves the interval as it is.
 */
export async function reconcileActivity(deps: ActivityDeps & { threads?: ThreadActivityProbe }): Promise<number> {
  let closed = 0;
  for (const runId of deps.lifecycle.listOpenActivityRunIds()) {
    const run = deps.lifecycle.getRun(runId);
    let working: boolean | undefined = false;
    if (run !== null && run.state === "active" && run.threadId !== null) {
      working = deps.threads === undefined ? undefined : await deps.threads.isWorking(run.threadId).catch(() => undefined);
    }
    if (working === false) {
      deps.lifecycle.closeActivity(runId, deps.clock.now().toISOString());
      closed += 1;
    }
  }
  return closed;
}
