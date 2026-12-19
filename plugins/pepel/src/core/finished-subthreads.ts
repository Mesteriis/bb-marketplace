/**
 * Which subthreads are finished: done with their work, with nothing left to
 * wait for, and untouched for a while. Cleanup lists them so the owner can
 * archive the ones he ticks; this module only decides and words it.
 */

export interface SubthreadFacts {
  /** A thread without a parent is a main thread, never listed. */
  parentThreadId: string | null;
  status: string;
  /** `none`, `waiting` or `failed`: messages queued for the thread. */
  queuedWork: string;
  hasPendingInteraction: boolean;
  /** Background agents, commands, plan modes and workflows still going. */
  busy: number;
  pinned: boolean;
  updatedAt: number;
  /** Unarchived threads that have this one as their parent. */
  openChildren: number;
  lastReadAt: number | null;
  latestAttentionAt: number | null;
}

/** The only states a thread rests in; every other status means something is under way. */
const AT_REST = new Set(["idle", "error"]);

export function isFinishedSubthread(facts: SubthreadFacts, at: { now: number; minutes: number }): boolean {
  return (
    facts.parentThreadId !== null &&
    AT_REST.has(facts.status) &&
    facts.queuedWork === "none" &&
    !facts.hasPendingInteraction &&
    facts.busy === 0 &&
    !facts.pinned &&
    facts.openChildren === 0 &&
    at.now - facts.updatedAt >= at.minutes * 60_000
  );
}

/** What the owner should look at before archiving. */
export function finishedMarks(facts: SubthreadFacts): ("failed" | "unread")[] {
  const marks: ("failed" | "unread")[] = [];
  if (facts.status === "error") marks.push("failed");
  if (facts.latestAttentionAt !== null && facts.latestAttentionAt > (facts.lastReadAt ?? 0)) marks.push("unread");
  return marks;
}

export function finishedDetail(input: { parentTitle: string | null; idleMinutes: number; marks: readonly string[] }): string {
  const parts = [...(input.parentTitle === null ? [] : [`under ${input.parentTitle}`]), `idle ${input.idleMinutes} min`, ...input.marks];
  return parts.join(" · ");
}
