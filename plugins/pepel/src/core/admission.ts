/**
 * Admission under the subthread limit: whether a message may start a turn at
 * once or must wait for a place. Only subthreads (threads with a parent) are
 * counted; main threads are never held. When families are given, a place is
 * also kept for a family under its share (see `familyShares`). Pure; the
 * `message.dispatch` hook gathers the input and acts on the answer.
 */
import { familyShares, type Priority } from "./family-shares";

export interface AdmissionInput {
  attempt: "start-turn" | "join-turn";
  thread: { id: string; status: string; parentThreadId: string | null };
  /** Host the turn will run on; null when BB did not name it. */
  hostId: string | null;
  /** Host that Pepel limits; null while it is unknown. */
  limitHostId: string | null;
  limit: number | null;
  senderThreadId: string | "mixed" | null;
  initiator: "user" | "agent" | "system" | "mixed";
  running: readonly { id: string; hostId: string | null }[];
  /** undefined: the directory does not know the thread. */
  parentOf(threadId: string): string | null | undefined;
  hasChildren(threadId: string): boolean;
  /** Without this field the decision works as without shares. */
  families?: {
    /** undefined: the root of the thread is unknown; it takes no part in shares. */
    rootOf(threadId: string): string | undefined;
    priorityOf(root: string): Priority;
    /** Threads that Pepel holds on this host. */
    waiting: readonly string[];
  };
}

export type AdmissionPass =
  | "joining"
  | "no-limit"
  | "main"
  | "other-host"
  | "child-reply"
  | "child-notice"
  | "free"
  | "lent";

export type Admission =
  | { action: "proceed"; why: AdmissionPass }
  | { action: "wait"; cause: "limit"; running: number; limit: number }
  | { action: "wait"; cause: "share"; familyRunning: number; share: number };

export function decideAdmission(input: AdmissionInput): Admission {
  const { thread, limit } = input;
  if (input.attempt === "join-turn" || thread.status === "active" || thread.status === "starting") {
    return { action: "proceed", why: "joining" };
  }
  if (limit === null) return { action: "proceed", why: "no-limit" };
  if (thread.parentThreadId === null) return { action: "proceed", why: "main" };
  if (input.hostId === null || input.limitHostId === null || input.hostId !== input.limitHostId) {
    return { action: "proceed", why: "other-host" };
  }
  const sender = input.senderThreadId;
  if (sender !== null && sender !== "mixed" && input.parentOf(sender) === thread.id) {
    return { action: "proceed", why: "child-reply" };
  }
  if (input.initiator === "system" && input.hasChildren(thread.id)) {
    return { action: "proceed", why: "child-notice" };
  }
  // A running thread the directory does not know counts as a subthread.
  const counted = input.running.filter(
    (entry) => entry.hostId === input.limitHostId && entry.id !== thread.id && input.parentOf(entry.id) !== null,
  );
  if (counted.length >= limit) return { action: "wait", cause: "limit", running: counted.length, limit };
  return input.families ? decideByShares(input, counted, limit, input.families) : { action: "proceed", why: "free" };
}

/** A place is free; decide whether this thread's family may take it. */
function decideByShares(
  input: AdmissionInput,
  counted: readonly { id: string }[],
  limit: number,
  families: NonNullable<AdmissionInput["families"]>,
): Admission {
  const own = families.rootOf(input.thread.id);
  if (own === undefined) return { action: "proceed", why: "free" };

  const runningByRoot = new Map<string, number>();
  for (const entry of counted) {
    const root = families.rootOf(entry.id);
    if (root !== undefined) runningByRoot.set(root, (runningByRoot.get(root) ?? 0) + 1);
  }
  const runningIds = new Set(input.running.map((entry) => entry.id));
  const held = new Set<string>();
  for (const id of families.waiting) {
    if (id === input.thread.id || runningIds.has(id)) continue;
    const root = families.rootOf(id);
    if (root !== undefined && root !== own) held.add(root);
  }

  const roots = new Set<string>([own, ...runningByRoot.keys(), ...held]);
  const shares = familyShares(
    limit,
    [...roots].map((root) => ({ root, priority: families.priorityOf(root) })),
  );
  const familyRunning = runningByRoot.get(own) ?? 0;
  const share = shares.get(own) ?? 0;
  if (familyRunning < share) return { action: "proceed", why: "free" };
  for (const root of held) {
    if ((runningByRoot.get(root) ?? 0) < (shares.get(root) ?? 0)) {
      return { action: "wait", cause: "share", familyRunning, share };
    }
  }
  return { action: "proceed", why: "lent" };
}

/** `3 of 3 subthreads running` */
export function waitReason(wait: Extract<Admission, { action: "wait" }>): string {
  if (wait.cause === "limit") return `${wait.limit} of ${wait.limit} subthreads running`;
  return `${wait.familyRunning} of ${wait.share} places of this main thread used; a free place is kept for another`;
}
