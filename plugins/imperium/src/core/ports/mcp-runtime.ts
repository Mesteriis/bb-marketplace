import type { AdapterResult } from "./errors.ts";

export interface McpServerOffer {
  readonly name: string;
  readonly route?: string;
  readonly url?: string;
}

/** B15: выдача агенту набора MCP-серверов на сессию. Без поддержки хоста — `AdapterUnsupported`. */
export interface McpRuntimePort {
  contributeMcpServers(provider: (context: { readonly threadId: string }) => readonly McpServerOffer[]): AdapterResult<{ readonly dispose: () => void }>;
}
