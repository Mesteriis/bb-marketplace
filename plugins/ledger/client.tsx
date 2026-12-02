import { useMemo, useRef } from "react";
import { experimental_usePluginId, useRpc } from "@get-bb/plugin-sdk/app";
import { createLedgerClient } from "./src/adapters/bb/client/index.ts";

export function useLedgerClient() {
  const pluginId = experimental_usePluginId();
  const rpc = useRpc();
  const transport = useRef(rpc);
  transport.current = rpc;
  return useMemo(() => createLedgerClient({
    pluginId, origin: window.location.origin,
    rpc: { call: (...args) => transport.current.call(...args) },
  }), [pluginId]);
}
