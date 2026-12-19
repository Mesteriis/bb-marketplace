/**
 * Binds the in-memory pieces (thread parents, the priorities the owner set, the threads Pepel holds)
 * to the pure family rules, so the dispatch gate and the limit status read the same families.
 * Nothing here does I/O.
 */
import type { Priority } from "../../core/family-shares";
import { buildFamilies, type FamilyRow } from "../../core/family-view";
import type { PriorityStore } from "./priority-store";
import type { ThreadParents } from "./thread-parents";
import type { QueuedEntry, Waiting, WaitingRow } from "./waiting";

export type SetPriorityResult = "set" | "unknown_thread" | "not_a_main_thread";

export function createFamilies(deps: { parents: ThreadParents; priorities: PriorityStore; waiting: Waiting }) {
  const priorityOf = (root: string): Priority => deps.priorities.get(root);
  return {
    /** What the dispatch gate reads on every decision. */
    forGate: { priorityOf, waiting: () => deps.waiting.threads() },
    /** The families as the limit status lists them. */
    status(input: {
      limit: number | null;
      running: readonly { id: string }[];
      weightOf?(threadId: string): number;
      mains: readonly { id: string }[];
      runningIds: ReadonlySet<string>;
      titleOf(threadId: string): string | null;
    }): FamilyRow[] {
      return buildFamilies({
        ...input,
        waiting: deps.waiting.threads(),
        rootOf: (id) => deps.parents.rootOf(id),
        isMainThread: (id) => deps.parents.parentOf(id) === null,
        priorityOf,
      });
    },
    /** The waiting threads with their reasons, longest wait first. */
    waitingRows: (): WaitingRow[] => deps.waiting.rows(),
    /** Starts the read of the rows the queue held for this plugin before it started. */
    beginWaitingSeed: () => deps.waiting.beginSeed(),
    /** A queued row appeared or moved; counted only if this plugin holds it. True when it released a row Pepel was holding. */
    queued: (entry: QueuedEntry): boolean => deps.waiting.queued(entry),
    /** A queued row dispatched or was cancelled; true when Pepel was holding it. */
    gone: (entry: QueuedEntry): boolean => deps.waiting.gone(entry),
    /** Only a known main thread takes a priority. */
    setPriority(threadId: string, priority: Priority): SetPriorityResult {
      const parent = deps.parents.parentOf(threadId);
      if (parent === undefined) return "unknown_thread";
      if (parent !== null) return "not_a_main_thread";
      deps.priorities.set(threadId, priority);
      return "set";
    },
    /** The thread was archived or deleted. */
    forget(threadId: string): void {
      // The waiting set first: a failed database write must not leave it uncleaned.
      deps.waiting.forget(threadId);
      deps.priorities.forget(threadId);
    },
  };
}
