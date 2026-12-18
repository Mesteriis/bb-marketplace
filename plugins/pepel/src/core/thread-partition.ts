/**
 * Which popover list each thread belongs to. A main thread is never a place
 * under the subthread limit: it is listed once, among the main threads, even
 * when the CPU sample names it. Pure; the popover draws from it.
 */

export interface PartitionThread {
  threadId: string;
  title: string | null;
  /** False: listed with the main threads but not running a turn, so it keeps its place in the other lists. */
  mainRunning?: boolean;
}

export interface Partition<R> {
  /** Sampled rows whose thread runs a turn, in sample order. */
  sampledRunning: R[];
  /** Running subthreads the sample left out. */
  quietRunning: PartitionThread[];
  /** Sampled rows not running a turn, busy first and idle apart. */
  restBusy: R[];
  restIdle: R[];
  /** Running main threads, as given. */
  mains: PartitionThread[];
  /** Rows drawn above the main threads (places and "No turn running"). */
  listed: number;
  /** Nothing to show at all: no rows and no main thread. */
  empty: boolean;
}

export function partitionThreads<R extends { thread: { threadId: string } }>(input: {
  busy: readonly R[];
  idle: readonly R[];
  /** Running subthreads; null when they cannot be listed. */
  running: readonly PartitionThread[] | null;
  mains: readonly PartitionThread[] | null;
  runsTurn: (threadId: string) => boolean;
}): Partition<R> {
  const mains = [...(input.mains ?? [])];
  const mainIds = new Set(mains.filter((thread) => thread.mainRunning !== false).map((thread) => thread.threadId));
  const keep = (rows: readonly R[]) => rows.filter((row) => !mainIds.has(row.thread.threadId));
  const busy = keep(input.busy);
  const idle = keep(input.idle);
  const sampledIds = new Set([...busy, ...idle].map((row) => row.thread.threadId));
  const sampledRunning = [...busy, ...idle].filter((row) => input.runsTurn(row.thread.threadId));
  const quietRunning = (input.running ?? []).filter((thread) => !sampledIds.has(thread.threadId) && !mainIds.has(thread.threadId));
  const restBusy = busy.filter((row) => !input.runsTurn(row.thread.threadId));
  const restIdle = idle.filter((row) => !input.runsTurn(row.thread.threadId));
  const listed = sampledRunning.length + quietRunning.length + restBusy.length + restIdle.length;
  return { sampledRunning, quietRunning, restBusy, restIdle, mains, listed, empty: listed + mains.length === 0 };
}
