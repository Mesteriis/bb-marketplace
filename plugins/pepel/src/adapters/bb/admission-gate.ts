/**
 * Answers BB's `message.dispatch` check: a message to a subthread waits while
 * the subthread limit is full, or while a free place is kept for another family
 * that is under its share; anything else proceeds. BB fails message sending in
 * every thread when a hook handler throws, so `decide` never throws and answers
 * `proceed` on any failure.
 */
import { type AdmissionInput, type AdmissionPass, decideAdmission, waitReason } from "../../core/admission";
import type { Priority } from "../../core/family-shares";
import type { ThreadParents } from "./thread-parents";

export interface GateContext {
  attempt: "start-turn" | "join-turn";
  thread: { id: string; status: string; parentThreadId: string | null };
  host: { id: string } | null;
  senderThreadId: string | "mixed" | null;
  initiator: "user" | "agent" | "system" | "mixed";
}

export type GateDecision = { action: "proceed" } | { action: "wait"; reason: string };

export interface RunningThread {
  id: string;
  hostId: string | null;
}

export interface AdmissionGateDeps {
  parents: ThreadParents;
  /** Subthread limit and its host from memory; no I/O. */
  limit(): { limit: number | null; hostId: string | null };
  /** Priorities and the threads Pepel holds, both from memory; without it the limit is not shared by priority. */
  families?: { priorityOf(root: string): Priority; waiting(): string[] };
  /** Places a running thread takes, from memory; without it (or when it throws) every thread takes one. */
  weightOf?(threadId: string): number;
  listRunning(options?: { signal?: AbortSignal }): Promise<RunningThread[]>;
  warn(message: string): void;
  /** How long `listRunning` may take before the gate gives up and proceeds; default 3 s. */
  timeoutMs?: number;
}

/** BB gives a dispatch hook 10 s; the running list gets less so the answer still arrives in time. */
export const DEFAULT_TIMEOUT_MS = 3000;

/** Runs `work` with an abort signal and rejects when it takes longer than `ms`; the timer is always cleared. */
export async function withTimeout<T>(work: (signal: AbortSignal) => Promise<T>, ms: number, label = "listRunning"): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`${label} took longer than ${ms} ms`));
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const PROCEED: GateDecision = { action: "proceed" };

/**
 * A weight reader that cannot fail the decision: a value other than 2 is 1, and after the first throw every
 * thread weighs 1 for the rest of the run, with one warning in all.
 */
export function guardWeights(weightOf: (threadId: string) => number, warn: (message: string) => void): (threadId: string) => 1 | 2 {
  let broken = false;
  return (threadId) => {
    if (broken) return 1;
    try {
      return weightOf(threadId) === 2 ? 2 : 1;
    } catch (error) {
      broken = true;
      try {
        warn(`reading the weights of places failed; every thread counts as one: ${error instanceof Error ? error.message : String(error)}`);
      } catch {
        // Nothing left to report to.
      }
      return 1;
    }
  };
}

/** Passes decided before any counting; more running threads cannot change them. */
const FINAL_PASSES: ReadonlySet<AdmissionPass> = new Set<AdmissionPass>([
  "joining",
  "no-limit",
  "main",
  "other-host",
  "child-reply",
  "child-notice",
]);

export function createAdmissionGate(deps: AdmissionGateDeps): { decide(context: GateContext): Promise<GateDecision> } {
  const warn = (message: string): void => {
    try {
      deps.warn(message);
    } catch {
      // Nothing left to report to; the answer must still be `proceed`.
    }
  };

  const weightOf = deps.weightOf === undefined ? undefined : guardWeights(deps.weightOf, warn);

  return {
    async decide(context) {
      try {
        deps.parents.note(context.thread);
        const { limit, hostId: limitHostId } = deps.limit();
        const input: AdmissionInput = {
          attempt: context.attempt,
          thread: context.thread,
          hostId: context.host?.id ?? null,
          limitHostId,
          limit,
          senderThreadId: context.senderThreadId,
          initiator: context.initiator,
          running: [],
          parentOf: (id) => deps.parents.parentOf(id),
          hasChildren: (id) => deps.parents.hasChildren(id),
          weightOf,
          families: deps.families && {
            rootOf: (id) => deps.parents.rootOf(id),
            priorityOf: (root) => deps.families!.priorityOf(root),
            waiting: deps.families.waiting(),
          },
        };
        // First pass without a count: every check that precedes counting
        // answers here. Only these passes are final; a wait, `free` or `lent`
        // depends on the running threads (and the shares), so they are listed.
        const first = decideAdmission(input);
        if (first.action === "proceed" && FINAL_PASSES.has(first.why)) return PROCEED;

        const running = await withTimeout((signal) => deps.listRunning({ signal }), deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
        if (!Array.isArray(running)) throw new Error("listRunning did not return a list");
        const second = decideAdmission({ ...input, running });
        return second.action === "wait" ? { action: "wait", reason: waitReason(second) } : PROCEED;
      } catch (error) {
        warn(`admission gate: ${error instanceof Error ? error.message : String(error)}`);
        return PROCEED;
      }
    },
  };
}
