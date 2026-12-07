// What the banner and the panel share: the thread's views from the server,
// kept current by the zone's realtime events.
import { useCallback, useEffect, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract } from "./contract";
import type { StoredView } from "./store";

export function reportFailure(error: unknown): void {
  toast.error(error instanceof Error ? error.message : String(error));
}

/** The thread's stored views (newest first, then those linked to it), refetched when the server says they changed. */
export function useZoneViews(threadId: string | null): { views: StoredView[]; replace: (view: StoredView) => void } {
  const rpc = useRpc<typeof rpcContract>();
  const [views, setViews] = useState<StoredView[]>([]);
  const refetch = useCallback(() => {
    if (threadId === null) return;
    rpc.call("zone_list", { threadId }).then(({ views: all }) => setViews(all), () => undefined);
  }, [rpc, threadId]);
  useEffect(refetch, [refetch]);
  const onSignal = useCallback(
    (payload: unknown) => {
      if (threadId !== null && (payload as { threadId?: string } | null)?.threadId === threadId) refetch();
    },
    [threadId, refetch],
  );
  useRealtime("treadchat-zone-changed", onSignal);
  useRealtime("treadchat-zone-published", onSignal);
  /** A view the server just returned replaces its older copy. */
  const replace = useCallback((view: StoredView) => setViews((current) => current.map((candidate) => (candidate.id === view.id ? view : candidate))), []);
  return { views, replace };
}
