import { describe, expect, it } from "vitest";
import { rdpRelayRequestSchema, rdpRelayStatusSchema } from "./rdp-protocol.ts";

describe("RDP relay wire contract", () => {
  it("only lets the owner supply a nonzero port, or null to stop", () => {
    const command = { type: "rdp.relay", id: 2, sessionId: 7 };
    expect(rdpRelayRequestSchema.parse({ ...command, port: 8080 })).toEqual({ ...command, port: 8080 });
    expect(rdpRelayRequestSchema.parse({ ...command, port: null })).toEqual({ ...command, port: null });
    expect(rdpRelayRequestSchema.safeParse({ ...command, port: 0 }).success).toBe(false);
    expect(rdpRelayRequestSchema.safeParse({ ...command, port: 8080, host: "other.example" }).success).toBe(false);
  });

  it("only displays a remote port while the Windows listener is active", () => {
    expect(rdpRelayStatusSchema.safeParse({ state: "listening", port: 52124 }).success).toBe(true);
    expect(rdpRelayStatusSchema.safeParse({ state: "listening", port: null }).success).toBe(false);
    expect(rdpRelayStatusSchema.safeParse({ state: "closed", port: 52124 }).success).toBe(false);
  });
});
