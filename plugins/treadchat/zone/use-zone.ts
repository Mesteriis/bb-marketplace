// What the banner and the panel share: the thread's views from the server,
// kept current by the zone's realtime events.
import { useCallback, useEffect, useRef, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract } from "./contract";
import type { StoredView } from "./store";

const NONE: StoredView[] = [];

export function reportFailure(error: unknown): void {
  toast.error(error instanceof Error ? error.message : String(error));
}

/** The thread's stored views (newest first, then those linked to it), refetched when the server says they changed. */
export function useZoneViews(threadId: string | null): { views: StoredView[]; loaded: boolean; replace: (view: StoredView) => void } {
  const rpc = useRpc<typeof rpcContract>();
  // The views come with the thread they were read for: another thread's list is never this one's.
  const [data, setData] = useState<{ threadId: string | null; views: StoredView[] }>({ threadId: null, views: [] });
  const loaded = threadId !== null && data.threadId === threadId;
  const views = loaded ? data.views : NONE;
  // Only the newest request may write: a slower, older response must not bring back old data.
  const latest = useRef(0);
  const refetch = useCallback(() => {
    if (threadId === null) return;
    const request = ++latest.current;
    rpc.call("zone_list", { threadId }).then(
      ({ views: all }) => {
        if (request !== latest.current) return;
        setData({ threadId, views: all });
      },
      () => undefined,
    );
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
  const replace = useCallback((view: StoredView) => {
    // A list requested before this answer may predate it.
    latest.current++;
    setData((current) => ({ ...current, views: current.views.map((candidate) => (candidate.id === view.id ? view : candidate)) }));
  }, []);
  return { views, loaded, replace };
}
