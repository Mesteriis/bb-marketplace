import { useCallback, useEffect, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { LimitStatusView, rpcContract } from "../lib/contract";
import { LIMIT_CHANGED } from "../lib/signals";

export interface LimitState {
  /** The last status read; kept while a later read or an action fails. */
  status: LimitStatusView | null;
  /** Why the last read or action failed, until the next one succeeds. */
  error: string | null;
  busy: boolean;
  setAuto: (enabled: boolean) => void;
  hold: (limit: number, hours: 1 | 2 | 4 | 8) => void;
  release: () => void;
}

/** The host's thread limit; refetched whenever the server says it changed. */
export function useLimit(): LimitState {
  const rpc = useRpc<typeof rpcContract>();
  const [status, setStatus] = useState<LimitStatusView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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

  const act = useCallback(
    (call: () => Promise<LimitStatusView>) => {
      setBusy(true);
      settle(call()).then(
        () => setBusy(false),
        () => setBusy(false),
      );
    },
    [settle],
  );

  return {
    status,
    error,
    busy,
    setAuto: (enabled) => act(() => rpc.call("limitAuto", { enabled })),
    hold: (limit, hours) => act(() => rpc.call("limitHold", { limit, hours })),
    release: () => act(() => rpc.call("limitRelease")),
  };
}
