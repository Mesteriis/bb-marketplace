/**
 * Finished subthreads the owner may archive. Reads BB's thread list fresh
 * each time (no shared recent read: a thread that has just started a turn
 * must show as active when a plan is applied) and archives one thread per
 * row. The rules are in src/core/finished-subthreads.ts.
 */
import type { CleanupRow, KindReport } from "../../../core/cleanup-plan";
import { type SubthreadFacts, finishedDetail, finishedMarks, isFinishedSubthread } from "../../../core/finished-subthreads";
import type { ApplyResult, CleanupSource } from "./source";

const MAX_ROWS = 100;
const PREFIX = "finished:";

/** The fields of a `threads.list` summary this source reads. */
export interface ThreadSummaryLike {
  id: string;
  title?: string | null;
  status: string;
  parentThreadId: string | null;
  updatedAt: number;
  pinnedAt: number | null;
  queuedWork: string;
  hasPendingInteraction: boolean;
  lastReadAt: number | null;
  latestAttentionAt: number | null;
  activity: {
    activeBackgroundAgentCount: number;
    activeBackgroundCommandCount: number;
    activePlanModeCount: number;
    activeWorkflowCount: number;
  };
}

export interface FinishedSubthreadsDeps {
  /** Every unarchived thread, read now; `complete` is false when the read was cut short. */
  list(): Promise<{ threads: readonly ThreadSummaryLike[]; complete: boolean }>;
  archive(threadId: string): Promise<unknown>;
  now(): number;
  minutes(): Promise<number>;
}

export function createFinishedSubthreadsSource(deps: FinishedSubthreadsDeps): CleanupSource {
  return {
    kind: "finished-subthreads",
    // A thread that starts a turn while earlier rows are applied must show as active for the next one.
    fresh: true,
    async collect(): Promise<KindReport> {
      let threads: readonly ThreadSummaryLike[];
      let minutes: number;
      try {
        const read = await deps.list();
        // Open children are counted from the list: a partial list would hide them.
        if (!read.complete) return { kind: "finished-subthreads", unavailable: "The thread list could not be read completely.", rows: [] };
        threads = read.threads;
        minutes = await deps.minutes();
      } catch {
        return { kind: "finished-subthreads", unavailable: "BB's threads could not be listed.", rows: [] };
      }
      const now = deps.now();
      const titles = new Map(threads.map((thread) => [thread.id, thread.title ?? thread.id] as const));
      const children = new Map<string, number>();
      for (const thread of threads) {
        if (thread.parentThreadId !== null) children.set(thread.parentThreadId, (children.get(thread.parentThreadId) ?? 0) + 1);
      }
      const found = threads.flatMap((thread) => {
        const activity = thread.activity;
        const facts: SubthreadFacts = {
          parentThreadId: thread.parentThreadId,
          status: thread.status,
          queuedWork: thread.queuedWork,
          hasPendingInteraction: thread.hasPendingInteraction,
          busy: activity.activeBackgroundAgentCount + activity.activeBackgroundCommandCount + activity.activePlanModeCount + activity.activeWorkflowCount,
          pinned: thread.pinnedAt !== null,
          updatedAt: thread.updatedAt,
          openChildren: children.get(thread.id) ?? 0,
          lastReadAt: thread.lastReadAt,
          latestAttentionAt: thread.latestAttentionAt,
        };
        if (!isFinishedSubthread(facts, { now, minutes })) return [];
        const row: CleanupRow = {
          id: `${PREFIX}${thread.id}`,
          kind: "finished-subthreads",
          title: thread.title ?? thread.id,
          detail: finishedDetail({
            parentTitle: thread.parentThreadId === null ? null : (titles.get(thread.parentThreadId) ?? null),
            parentGone: thread.parentThreadId !== null && !titles.has(thread.parentThreadId),
            idleMinutes: Math.floor((now - thread.updatedAt) / 60_000),
            marks: finishedMarks(facts),
          }),
          bytes: null,
          preselected: false,
          skipped: null,
          // A thread that ran again changes both, so a ticked row is stale.
          fingerprint: `${thread.status}:${thread.updatedAt}`,
        };
        return [{ row, idleSince: thread.updatedAt }];
      });
      found.sort((a, b) => a.idleSince - b.idleSince);
      return { kind: "finished-subthreads", unavailable: null, rows: found.slice(0, MAX_ROWS).map((entry) => entry.row) };
    },
    async apply(row): Promise<ApplyResult> {
      const threadId = row.id.slice(PREFIX.length);
      if (!row.id.startsWith(PREFIX) || threadId === "") return { ok: false, detail: "Not a thread this plan listed." };
      try {
        await deps.archive(threadId);
        return { ok: true, detail: "archived" };
      } catch (error) {
        return { ok: false, detail: error instanceof Error ? error.message.slice(0, 300) : "The archive failed." };
      }
    },
  };
}
