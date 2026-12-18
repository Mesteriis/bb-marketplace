import { useCallback, useEffect, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { LimitStatusView, rpcContract } from "../lib/contract";
import { LIMIT_CHANGED } from "../lib/signals";
import { ACTION_DEADLINE_MS, type DeadlineTimer, runWithDeadline } from "../src/core/action-deadline";
import type { Priority } from "../src/core/family-shares";
import { stepTarget } from "../src/core/slots";

const realTimer: DeadlineTimer = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface LimitState {
  /** The last status read; kept while a later read or an action fails. */
  status: LimitStatusView | null;
  /** Why the last read or action failed, until the next one succeeds. */
  error: string | null;
  busy: boolean;
  setAuto: (enabled: boolean) => void;
  hold: (limit: number, hours: 1 | 2 | 4 | 8) => void;
  /** One step up or down, held for STEP_HOLD_HOURS; nothing when there is nowhere to step. */
  step: (delta: 1 | -1) => void;
  release: () => void;
  /** Gives a main thread a priority; the status changes only with the answer. */
  setPriority: (threadId: string, priority: Priority) => void;
  /** The main thread whose priority change is in flight. */
  priorityBusy: string | null;
  /** Why the last priority change failed, for the row it concerned, until the next change. */
  priorityError: { threadId: string; message: string } | null;
}

/** How long a limit set with the stepper stays before the rule takes over again. */
export const STEP_HOLD_HOURS = 2;

/** The subthread limit; refetched whenever the server says it changed. */
export function useLimit(): LimitState {
  const rpc = useRpc<typeof rpcContract>();
  const [status, setStatus] = useState<LimitStatusView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [priorityBusy, setPriorityBusy] = useState<string | null>(null);
  const [priorityError, setPriorityError] = useState<{ threadId: string; message: string } | null>(null);

  const settle = useCallback((call: Promise<LimitStatusView>) => {
    call.then(
      (next) => {
        setStatus(next);
        setError(null);
      },
      (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)),
    );
    return call;
  }, []);
  const refetch = useCallback(() => void settle(rpc.call("limitStatus")), [rpc, settle]);
  useEffect(refetch, [refetch]);
  useRealtime(LIMIT_CHANGED, refetch);

  const act = useCallback((call: () => Promise<LimitStatusView>) => {
    setBusy(true);
    runWithDeadline(call, ACTION_DEADLINE_MS, realTimer, {
      onResult: (next) => {
        setStatus(next);
        setError(null);
      },
      onError: setError,
      onDone: () => setBusy(false),
    });
  }, []);

  const setPriority = useCallback(
    (threadId: string, priority: Priority) => {
      setPriorityBusy(threadId);
      setPriorityError(null);
      runWithDeadline(() => rpc.call("prioritySet", { threadId, priority }), ACTION_DEADLINE_MS, realTimer, {
        onResult: setStatus,
        onError: (message) => setPriorityError({ threadId, message }),
        onDone: () => setPriorityBusy(null),
      });
    },
    [rpc],
  );

  return {
    status,
    error,
    busy,
    setAuto: (enabled) => act(() => rpc.call("limitAuto", { enabled })),
    hold: (limit, hours) => act(() => rpc.call("limitHold", { limit, hours })),
    step: (delta) => {
      const target = stepTarget(status?.limit ?? null, delta, status?.automatic ?? null);
      if (target !== null) act(() => rpc.call("limitHold", { limit: target, hours: STEP_HOLD_HOURS }));
    },
    release: () => act(() => rpc.call("limitRelease")),
    setPriority,
    priorityBusy,
    priorityError,
  };
}
