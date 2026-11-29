import { expect, it, vi } from "vitest";
import type { ConnectionProfile } from "../../core/connection-profile.ts";
import { parsePosix } from "../../core/path.ts";
import { createSmbEndpointProvider, createSmbProtocol } from "./smb-endpoint.ts";

const signal = () => new AbortController().signal;
const UUID = "5b568675-f842-4a96-83e0-78ae53d96024";
const TARGET = "c".repeat(64);
const base = {
  id: UUID, protocol: "smb", name: "n", host: "smb.example.test", port: 445, username: "u", domain: null, share: "data", signing: "required",
  encryption: "required", encryptionConsent: false, secretRef: null, target: TARGET, createdAt: "2026-11-29T00:00:00.000Z", probe: null,
} as unknown as Extract<ConnectionProfile, { protocol: "smb" }>;
const probed = { ...base, probe: { at: "2026-11-29T00:00:00.000Z", target: TARGET, server: null, etag: null, atomicCreate: true, atomicReplace: true, versioning: null } } as ConnectionProfile;

function host() {
  return { binPath: vi.fn(async () => null), spawn: vi.fn(() => { throw new Error("must not spawn"); }), readRss: async () => null };
}

it("a provider made for one target refuses, before the secret is read and before any helper, once the profile points elsewhere", async () => {
  let current: ConnectionProfile | null = base;
  const secret = vi.fn(async () => ({ password: "x" }));
  const h = host();
  const provider = createSmbEndpointProvider(h, { id: "smb:" + UUID, uuid: UUID, profile: base, profiles: { profile: () => current, secret } });
  current = { ...base, target: "d".repeat(64) } as ConnectionProfile;
  await expect(provider.stat(parsePosix("/a"), signal())).rejects.toMatchObject({ code: "changed_since_plan" });
  current = null;
  await expect(provider.stat(parsePosix("/a"), signal())).rejects.toMatchObject({ code: "changed_since_plan" });
  expect(secret).not.toHaveBeenCalled();
  expect(h.spawn).not.toHaveBeenCalled();
});

it("the provider reads the profile at every use: the owner's probe turns write on without a new provider", () => {
  let current: ConnectionProfile = base;
  const provider = createSmbEndpointProvider(host(), { id: "smb:" + UUID, uuid: UUID, profile: base, profiles: { profile: () => current, secret: async () => ({ password: "x" }) } });
  expect([...provider.capabilities].sort()).toEqual(["list", "read", "seek", "stat"]);
  current = probed;
  expect([...provider.capabilities].sort()).toEqual(["list", "mkdir", "read", "remove", "rename", "seek", "stat", "write"]);
  current = { ...probed, checkWindowConsent: true } as ConnectionProfile;
  expect([...provider.capabilities].sort()).toEqual(["atomicReplace", "list", "mkdir", "read", "remove", "rename", "seek", "stat", "write"]);
  expect(provider.endpoint).toMatchObject({ provider: "smb", caseSensitive: false, machine: "smb.example.test:445" });
});

it("without a helper binary (not macOS arm64 / not installed) every call is unsupported and nothing is spawned", async () => {
  const h = host();
  const provider = createSmbEndpointProvider(h, { id: "smb:" + UUID, uuid: UUID, profile: base, profiles: { profile: () => base, secret: async () => ({ password: "x" }) } });
  await expect(provider.stat(parsePosix("/a"), signal())).rejects.toMatchObject({ code: "unsupported", reason: "archives_unavailable" });
  expect(h.spawn).not.toHaveBeenCalled();
});

it("the registry entry: smb, its matrix and its checker, which refuses a missing password and another protocol's profile", async () => {
  const entry = createSmbProtocol(host());
  expect(entry.kind).toBe("smb");
  expect(entry.checker.probe).toBeTypeOf("function");
  await expect(entry.checker.probe({ profile: base, secret: null, probeKey: ".commander-probe-x", signal: signal() })).rejects.toMatchObject({ code: "auth_failed", reason: "credential_missing" });
  await expect(entry.checker.probe({ profile: { ...base, protocol: "ftp" } as unknown as ConnectionProfile, secret: { password: "x" }, probeKey: ".commander-probe-x", signal: signal() })).rejects.toMatchObject({ code: "unsupported" });
});
