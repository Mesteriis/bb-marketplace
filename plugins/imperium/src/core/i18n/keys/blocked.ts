// i18n area `blocked` (owner: P3C-05). Reasons for a feature blocked because the host lacks a surface (ADR-0004 §4, A02).
// Machine ids never depend on the locale; labels live in src/ui/i18n/ru/blocked.ts.
// The area is NOT yet registered in src/core/i18n/keys.ts: the integrator adds one line (P3C-05 report, owner requests).
export const BLOCKED_IDS = [
  "spawn_missing", "threads_read_missing", "metadata_missing", "send_missing", "storage_missing", "http_route_missing",
  "rpc_missing", "agent_tools_missing", "mcp_gateway_missing", "host_entry_missing", "providers_missing", "secrets_missing",
  "provider_bridge_missing", "nav_panel_missing", "thread_chat_missing", "ui_runtime_missing", "capability_unknown",
] as const;

export type BlockedId = (typeof BLOCKED_IDS)[number];

export const BLOCKED_KEYS = BLOCKED_IDS.map((id) => `blocked.${id}` as const);

export type BlockedKey = `blocked.${BlockedId}`;
