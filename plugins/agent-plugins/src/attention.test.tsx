// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { serversNeedingAttention } from "./attention";

const app = await loadPluginApp(() => import("../app"));
const overlay = app.appOverlays.find((item) => item.id === "mcp-attention")!;

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function server(overrides: Record<string, unknown>) {
  return {
    pluginId: "plugin-1",
    serverId: "docs",
    type: "http",
    status: "ready",
    authStatus: "authenticated",
    lastError: null,
    approved: 1,
    enabled: true,
    configJson: "{}",
    ...overrides,
  };
}

function snapshot(mcpServers: ReturnType<typeof server>[]) {
  return {
    plugins: [{ id: "plugin-1", name: "Example Plugin", version: "1.0.0", specVersion: "1", sourceType: "path", sourceIntent: "", sourceResolved: null, status: "active", approval: "approved", lastError: null }],
    skills: [],
    mcpServers,
    dataDir: "/tmp/bb",
  };
}

describe("MCP attention", () => {
  it("flags enabled, approved remote servers that need auth or failed", () => {
    const flagged = serversNeedingAttention(snapshot([
      server({ serverId: "ok" }),
      server({ serverId: "expired", status: "needs-auth", authStatus: "unauthenticated" }),
      server({ serverId: "broken", status: "error", lastError: "401" }),
      server({ serverId: "off", status: "needs-auth", enabled: false }),
      server({ serverId: "unapproved", status: "needs-auth", approved: 0 }),
      server({ serverId: "local", status: "error", type: "stdio" }),
    ]));
    expect(flagged.map((s) => s.serverId)).toEqual(["expired", "broken"]);
    expect(flagged[0]!.pluginName).toBe("Example Plugin");
  });

  it("registers an app overlay and no footer button", () => {
    expect(overlay).toBeDefined();
    expect(app.experimentalSidebarFooterItems).toEqual([]);
  });

  it("renders nothing while every server is connected", async () => {
    const calls: string[] = [];
    const slot = renderSlot(overlay, {}, {
      rpc: { snapshot: () => { calls.push("snapshot"); return snapshot([server({})]); } } as never,
    });
    await waitFor(() => expect(calls).toContain("snapshot"));
    expect(slot.queryByRole("region", { name: "MCP connections" })).toBeNull();
  });

  it("shows servers needing sign-in, starts auth, and closes on request", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    const calls: string[] = [];
    const slot = renderSlot(overlay, {}, {
      rpc: {
        snapshot: () => snapshot([server({ status: "needs-auth", authStatus: "unauthenticated" })]),
        authenticate: () => { calls.push("authenticate"); return { url: null, status: "authenticated" }; },
      } as never,
    });

    await slot.findByRole("region", { name: "MCP connections" });
    fireEvent.click(slot.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(calls).toEqual(["authenticate"]));

    fireEvent.click(slot.getByRole("button", { name: "Close" }));
    expect(slot.queryByRole("region", { name: "MCP connections" })).toBeNull();
  });
});

describe.each(["panel", "overlay"] as const)("pending toggle in the %s", (surface) => {
  it.each(["enable", "disable"] as const)("confirms the exact %s action before submitting it", async (action) => {
    const enabled = action === "enable";
    const grant = vi.fn((_input: unknown) => ({ enabled, status: enabled ? "idle" : "disabled", lastError: null }));
    const token = vi.fn((input: unknown) => {
      if (!input || typeof input !== "object" || !("clientNonce" in input) || typeof input.clientNonce !== "string") throw new Error("Missing client nonce");
      setTimeout(() => void slot.emitRealtime("agent-plugins-confirm", {clientNonce:input.clientNonce, token:"test-toggle"}), 0);
      return {sent:true};
    });
    const data = {...snapshot([server({enabled:!enabled})]), requests:[{
      id:"request", pluginId:"plugin-1", serverId:"docs", action, source:"cli", threadId:null, reason:null, createdAt:1,
    }], updates:[]};
    const options = {rpc:{snapshot:()=>data,requestConfirmToken:token,setMcpEnabled:grant}};
    const slot = surface === "panel"
      ? renderSlot(app.navPanels[0]!, {subPath:""}, options)
      : renderSlot(overlay, {}, options);
    const button = await slot.findByRole("button", {name:enabled ? "Enable docs" : "Disable docs"});
    expect(grant).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(grant.mock.calls[0]?.[0]).toMatchObject({id:"plugin-1", serverId:"docs", enabled, confirmToken:"test-toggle"}));
    expect(token.mock.calls[0]?.[0]).toMatchObject({action, id:"plugin-1", serverId:"docs"});
  });
});
