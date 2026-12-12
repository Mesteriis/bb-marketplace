// BB's signal into the plugin's count of background changes: the server says «ledger:data» after background work that
// changed the data, and a connection that came back may have missed one — both are a reason to read again.
import { useEffect, useRef } from "react";
import { useRealtime, useRealtimeConnectionState } from "@get-bb/plugin-sdk/app";
import { live } from "./live.ts";

export const liveChannel = "ledger:data";

// A host without these hooks keeps the page: it only hears no signals. Chosen once, so the hooks' order never changes.
const hear: typeof useRealtime = typeof useRealtime === "function" ? useRealtime : () => undefined;
const connectionState: typeof useRealtimeConnectionState = typeof useRealtimeConnectionState === "function" ? useRealtimeConnectionState : () => "connected";

export function useLiveSignals() {
  hear(liveChannel, () => live.signal());
  const connection = connectionState();
  // The first connection is not a return: only one that was there before and came back.
  const connected = useRef(false);
  useEffect(() => {
    if (connection !== "connected") return;
    if (connected.current) live.signal();
    connected.current = true;
  }, [connection]);
}
