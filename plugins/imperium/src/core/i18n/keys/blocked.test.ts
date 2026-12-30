import { describe, expect, it } from "vitest";
import { BLOCKED_IDS, BLOCKED_KEYS } from "./blocked.ts";

// Литерал переписан вручную с ADR-0004 §3 («При отсутствии») и src/core/capabilities/adapter-capability.test.ts; не читается из проверяемого файла.
const KEYS_LITERAL = [
  "blocked.spawn_missing", "blocked.threads_read_missing", "blocked.metadata_missing", "blocked.send_missing", "blocked.storage_missing",
  "blocked.http_route_missing", "blocked.rpc_missing", "blocked.agent_tools_missing", "blocked.mcp_gateway_missing", "blocked.host_entry_missing",
  "blocked.providers_missing", "blocked.secrets_missing", "blocked.provider_bridge_missing", "blocked.nav_panel_missing",
  "blocked.thread_chat_missing", "blocked.ui_runtime_missing", "blocked.capability_unknown",
];

describe("i18n area blocked (owner P3C-05)", () => {
  it("ключи равны литералу, порядок значим", () => {
    expect([...BLOCKED_KEYS]).toEqual(KEYS_LITERAL);
  });
  it("размер области — 17, повторов нет", () => {
    expect(BLOCKED_KEYS.length).toBe(17);
    expect(BLOCKED_IDS.length).toBe(17);
    expect(new Set(BLOCKED_KEYS).size).toBe(17);
  });
  it("каждый ключ начинается с blocked. и не пересекается с областью status", () => {
    for (const k of BLOCKED_KEYS) expect(k.startsWith("blocked.")).toBe(true);
    expect(BLOCKED_KEYS.filter((k) => k.startsWith("status."))).toEqual([]);
  });
});
