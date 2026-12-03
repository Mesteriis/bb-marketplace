import { describe, expect, it } from "vitest";
import { sshRelayPortsSchema, sshRelayConfirmation } from "./ssh-relay.ts";

describe("SSH relay configuration", () => {
  it("only accepts two TCP ports and no addresses", () => {
    expect(sshRelayPortsSchema.parse({ localPort: 1, remotePort: 65535 })).toEqual({ localPort: 1, remotePort: 65535 });
    expect(sshRelayPortsSchema.safeParse({ localPort: 8080, remotePort: 1023 }).success).toBe(false);
    expect(sshRelayPortsSchema.safeParse({ localPort: 8080 }).success).toBe(false);
    expect(sshRelayPortsSchema.safeParse({ localPort: 8080, remotePort: 18080, bind: "0.0.0.0" }).success).toBe(false);
  });

  it("binds confirmation to the normalised endpoint and the pair of ports", () => {
    const endpoint = { host: "Linux.Example", port: null, username: "user" };
    const ports = { localPort: 8080, remotePort: 18080 };
    expect(sshRelayConfirmation(endpoint, ports)).toBe('["linux.example",22,"user",8080,18080]');
    expect(sshRelayConfirmation({ ...endpoint, username: "other" }, ports)).toBe('["linux.example",22,"other",8080,18080]');
  });
});
