/**
 * Admission under the subthread limit: whether a message may start a turn at
 * once or must wait for a place. Only subthreads (threads with a parent) are
 * counted; main threads are never held. Pure; the `message.dispatch` hook
 * gathers the input and acts on the answer.
 */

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
}

export type AdmissionPass =
  | "joining"
  | "no-limit"
  | "main"
  | "other-host"
  | "child-reply"
  | "child-notice"
  | "free";

export type Admission =
  | { action: "proceed"; why: AdmissionPass }
  | { action: "wait"; running: number; limit: number };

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
  const running = input.running.filter(
    (entry) => entry.hostId === input.limitHostId && entry.id !== thread.id && input.parentOf(entry.id) !== null,
  ).length;
  if (running < limit) return { action: "proceed", why: "free" };
  return { action: "wait", running, limit };
}

/** `3 of 3 subthreads running` */
export function waitReason(limit: number): string {
  return `${limit} of ${limit} subthreads running`;
}
