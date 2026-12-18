/**
 * Answers BB's `message.dispatch` check: a message to a subthread waits while
 * the subthread limit is full, anything else proceeds. BB fails message
 * sending in every thread when a hook handler throws, so `decide` never
 * throws and answers `proceed` on any failure.
 */
import { type AdmissionInput, decideAdmission, waitReason } from "../../core/admission";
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
  listRunning(): Promise<RunningThread[]>;
  warn(message: string): void;
}

const PROCEED: GateDecision = { action: "proceed" };

export function createAdmissionGate(deps: AdmissionGateDeps): { decide(context: GateContext): Promise<GateDecision> } {
  const warn = (message: string): void => {
    try {
      deps.warn(message);
    } catch {
      // Nothing left to report to; the answer must still be `proceed`.
    }
  };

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
        };
        // First pass without a count: every check that precedes counting
        // answers here, and more running threads can never turn a wait into a
        // proceed. Only `free` depends on the count.
        const first = decideAdmission(input);
        if (first.action === "wait") return { action: "wait", reason: waitReason(first.limit) };
        if (first.why !== "free") return PROCEED;

        const running = await deps.listRunning();
        if (!Array.isArray(running)) throw new Error("listRunning did not return a list");
        const second = decideAdmission({ ...input, running });
        return second.action === "wait" ? { action: "wait", reason: waitReason(second.limit) } : PROCEED;
      } catch (error) {
        warn(`admission gate: ${error instanceof Error ? error.message : String(error)}`);
        return PROCEED;
      }
    },
  };
}
