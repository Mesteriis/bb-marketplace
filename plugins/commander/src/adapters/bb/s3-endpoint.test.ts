import { afterEach, beforeEach, expect, it } from "vitest";
import type { ConnectionProfile } from "../../core/connection-profile.ts";
import { parsePosix } from "../../core/path.ts";
import { createEndpoints } from "./endpoints.ts";
import { createProtocolRegistry } from "./protocol-registry.ts";
import { createS3EndpointProvider, s3Protocol } from "./s3-endpoint.ts";
import { startFakeS3, type FakeS3 } from "./testing/fake-s3-server.ts";
import { s3Profile } from "./testing/s3-kit.ts";

const signal = () => new AbortController().signal;
const UUID = "5b568675-f842-4a96-83e0-78ae53d96024";
let fake: FakeS3;
beforeEach(async () => { fake = await startFakeS3(); });
afterEach(async () => { await fake.close(); });

async function pinnedProfile(over: Partial<{ target: string; secretRef: string | null }> = {}): Promise<Extract<ConnectionProfile, { protocol: "s3" }>> {
  const base = await s3Profile(fake.port);
  return { ...base, tlsPin: { sha256: fake.pin, certPem: fake.certPem }, ...over } as Extract<ConnectionProfile, { protocol: "s3" }>;
}

it("a provider made for one target refuses, before the secret is read and before the network, once the profile points elsewhere", async () => {
  const made = await pinnedProfile();
  let current: ConnectionProfile | null = made;
  let reads = 0;
  const provider = createS3EndpointProvider({
    id: "s3:" + UUID, uuid: UUID, profile: made,
    profiles: { profile: () => current, secret: async () => { reads++; return { secretAccessKey: "key-of-the-new-address" }; } },
  });
  current = { ...made, target: "b".repeat(64) } as ConnectionProfile;
  await expect(provider.stat(parsePosix("/a"), signal())).rejects.toMatchObject({ code: "changed_since_plan" });
  current = null;
  await expect(provider.stat(parsePosix("/a"), signal())).rejects.toMatchObject({ code: "changed_since_plan" });
  expect([reads, fake.requests.length]).toEqual([0, 0]);
});

function endpointsFor(state: { profile: Extract<ConnectionProfile, { protocol: "s3" }>; reads: string[] }) {
  const bb = {
    hosts: { experimental_client: () => ({ call: async () => { throw new Error("no host"); } }) },
    sdk: { hosts: { list: async () => [] }, plugins: { callRpc: async (call: { outputSchema: { parse(value: unknown): unknown } }) => call.outputSchema.parse({ profiles: [] }) } },
  };
  return createEndpoints(bb as never, () => null, {
    views: () => [{ id: "s3:" + UUID, provider: "s3", hostId: null, label: "S", machine: "127.0.0.1", readOnly: false, caseSensitive: true }],
    has: () => true, registry: createProtocolRegistry([s3Protocol]),
    profile: () => state.profile,
    secret: async () => { state.reads.push(state.profile.secretRef ?? "none"); return { secretAccessKey: "k" }; },
  });
}

it("a changed secret: the panel that was already open gets a new connection, which reads the new secret; the old one is closed", async () => {
  const state = { profile: await pinnedProfile({ secretRef: `cmdr:v1:s3:${UUID}:${"a".repeat(32)}` }), reads: [] as string[] };
  const endpoints = endpointsFor(state);
  await endpoints.prepare(["s3:" + UUID], signal());
  const first = endpoints.provider("s3:" + UUID);
  await first.stat(parsePosix("/a"), signal());
  expect(state.reads).toEqual([`cmdr:v1:s3:${UUID}:${"a".repeat(32)}`]);
  // The owner enters a new secret: another reference, same target.
  state.profile = { ...state.profile, secretRef: `cmdr:v1:s3:${UUID}:${"b".repeat(32)}` };
  await endpoints.prepare(["s3:" + UUID], signal());
  const second = endpoints.provider("s3:" + UUID);
  expect(second).not.toBe(first);
  await expect(first.stat(parsePosix("/a"), signal())).rejects.toMatchObject({ code: "not_found" });
  await second.stat(parsePosix("/a"), signal());
  expect(state.reads).toEqual([`cmdr:v1:s3:${UUID}:${"a".repeat(32)}`, `cmdr:v1:s3:${UUID}:${"b".repeat(32)}`]);
  await endpoints.close();
});
