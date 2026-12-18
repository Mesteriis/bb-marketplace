/**
 * Small pieces the server wires to BB's dispatch check: the `message.dispatch`
 * handler (a wrapper that can never throw), the fire-and-forget queue recheck,
 * and the split of running threads into subthreads (counted) and main threads
 * (not counted). The rules themselves live in `core/admission` and the gate.
 */
import type { MessageDispatchHookContext } from "@get-bb/plugin-sdk";
import type { GateContext, GateDecision } from "./admission-gate";

/** The part of BB's dispatch context the gate reads. */
export interface DispatchContextLike {
  attempt: GateContext["attempt"];
  thread: GateContext["thread"];
  host: { id: string } | null;
  senderThreadId: GateContext["senderThreadId"];
  initiator: GateContext["initiator"];
}

type MustBeTrue<T extends true> = T;

/**
 * Compile-time guard: BB's dispatch context must still provide every field the gate reads, with compatible
 * types. If the SDK renames or retypes one, `tsc` fails here instead of the gate reading `undefined` at runtime.
 */
export type DispatchContextFitsGate = MustBeTrue<MessageDispatchHookContext extends DispatchContextLike ? true : false>;

const PROCEED: GateDecision = { action: "proceed" };

/** BB fails every message send when a hook throws, so anything that goes wrong here answers `proceed`. */
export function createDispatchHandler(
  gate: { decide(context: GateContext): Promise<GateDecision> },
  warn: (message: string) => void,
): (context: DispatchContextLike) => Promise<GateDecision> {
  return async (context) => {
    try {
      return await gate.decide({
        attempt: context.attempt,
        thread: { id: context.thread.id, status: context.thread.status, parentThreadId: context.thread.parentThreadId },
        host: context.host === null ? null : { id: context.host.id },
        senderThreadId: context.senderThreadId,
        initiator: context.initiator,
      });
    } catch (error) {
      try {
        warn(`dispatch handler: ${error instanceof Error ? error.message : String(error)}`);
      } catch {
        // Nothing left to report to.
      }
      return PROCEED;
    }
  };
}

/** Asks BB to recheck its queue without waiting; a rejected call is logged and never unhandled. */
export function createRecheck(
  recheck: () => Promise<void>,
  warn: (message: string) => void,
): () => void {
  return () => {
    try {
      recheck().catch((error: unknown) => {
        warn(`queue recheck failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    } catch (error) {
      warn(`queue recheck failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
}

export interface RunningEntry {
  threadId: string;
  title: string | null;
}

/** The limit's host and where each running thread runs; subthreads elsewhere are not counted, like in the gate. */
export interface HostScope {
  limitHostId: string | null;
  hostOf(threadId: string): string | null | undefined;
}

/**
 * A running thread whose parent is known to be null is a main thread (listed whatever its host);
 * every other one counts as a subthread. With a known limit host only the subthreads on it count.
 */
export function splitRunning(
  threads: readonly RunningEntry[],
  parentOf: (threadId: string) => string | null | undefined,
  scope?: HostScope,
): { running: RunningEntry[]; mains: RunningEntry[] } {
  const running: RunningEntry[] = [];
  const mains: RunningEntry[] = [];
  for (const thread of threads) {
    if (parentOf(thread.threadId) === null) mains.push(thread);
    else if (scope === undefined || scope.limitHostId === null || scope.hostOf(thread.threadId) === scope.limitHostId) {
      running.push(thread);
    }
  }
  return { running, mains };
}
