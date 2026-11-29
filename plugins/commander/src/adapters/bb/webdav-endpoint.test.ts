import { afterEach, beforeEach, expect, it } from "vitest";
import type { ConnectionProfile } from "../../core/connection-profile.ts";
import { parsePosix } from "../../core/path.ts";
import { startFakeDav, type FakeDav } from "./testing/fake-webdav-server.ts";
import { davProfile } from "./testing/webdav-kit.ts";
import { createWebdavEndpointProvider } from "./webdav-endpoint.ts";

const signal = () => new AbortController().signal;
const UUID = "5b568675-f842-4a96-83e0-78ae53d96024";
let fake: FakeDav;
beforeEach(async () => { fake = await startFakeDav(); });
afterEach(async () => { await fake.close(); });

const webdav = (profile: ConnectionProfile) => profile as Extract<ConnectionProfile, { protocol: "webdav" }>;

it("a provider made for one target refuses, before the secret is read and before the network, once the profile points elsewhere", async () => {
  const made = webdav({ ...await davProfile(fake.port), tlsPin: { sha256: fake.pin, certPem: fake.certPem } } as ConnectionProfile);
  let current: ConnectionProfile | null = made;
  let reads = 0;
  const provider = createWebdavEndpointProvider({
    id: "webdav:" + UUID, uuid: UUID, profile: made,
    profiles: { profile: () => current, secret: async () => { reads++; return { password: "password-of-the-new-address" }; } },
  });
  current = { ...made, target: "b".repeat(64) } as ConnectionProfile;
  await expect(provider.stat(parsePosix("/a"), signal())).rejects.toMatchObject({ code: "changed_since_plan" });
  current = null;
  await expect(provider.stat(parsePosix("/a"), signal())).rejects.toMatchObject({ code: "changed_since_plan" });
  expect([reads, fake.log.length, fake.credentials()]).toEqual([0, 0, 0]);
});

it("writes are offered only by a fresh probe of this target: a stored probe of another target grants nothing", async () => {
  const made = webdav({ ...await davProfile(fake.port, { probe: {} }), tlsPin: { sha256: fake.pin, certPem: fake.certPem } } as ConnectionProfile);
  const stale = webdav({ ...made, probe: { ...made.probe!, target: "c".repeat(64) } } as ConnectionProfile);
  let current: ConnectionProfile = made;
  const provider = createWebdavEndpointProvider({
    id: "webdav:" + UUID, uuid: UUID, profile: made, profiles: { profile: () => current, secret: async () => ({ password: fake.password }) },
  });
  expect(provider.capabilities.has("write")).toBe(true);
  expect(provider.capabilities.has("atomicReplace")).toBe(true);
  current = stale;
  expect(provider.capabilities.has("write")).toBe(false);
  expect(provider.capabilities.has("atomicReplace")).toBe(false);
});

it("a secret of the wrong shape (an S3 key pair) is a missing secret", async () => {
  const made = webdav({ ...await davProfile(fake.port), tlsPin: { sha256: fake.pin, certPem: fake.certPem } } as ConnectionProfile);
  const provider = createWebdavEndpointProvider({
    id: "webdav:" + UUID, uuid: UUID, profile: made, profiles: { profile: () => made, secret: async () => ({ secretAccessKey: "k" }) },
  });
  await expect(provider.stat(parsePosix("/a"), signal())).rejects.toMatchObject({ code: "auth_failed", reason: "credential_missing" });
  expect(fake.log).toHaveLength(0);
});
