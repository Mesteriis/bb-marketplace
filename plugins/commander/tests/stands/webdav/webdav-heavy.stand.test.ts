// S31 (task 13): 1 GiB both ways on Apache mod_dav, Go x/net/webdav and rclone; and, on Apache only, 100 files of 64 KiB in one
// plan (the atomic write: reservation, upload, MOVE). Runs only with COMMANDER_STAND=webdav COMMANDER_STAND_HEAVY=1.
import { afterAll, beforeAll, it } from "vitest";
import { ConnectionProfile, targetDigest, writeAccess, type ProbeResult } from "../../../src/core/connection-profile.ts";
import { parsePosix } from "../../../src/core/path.ts";
import { DAV_ENDPOINT } from "../../../src/adapters/bb/testing/webdav-kit.ts";
import { createWebdavChecker } from "../../../src/adapters/bb/webdav-probe.ts";
import { createWebdavProvider, type WebdavProvider } from "../../../src/adapters/bb/webdav-provider.ts";
import { describeHeavy, manyFiles, roundTripGiB, treeLeftovers } from "../heavy.ts";
import { upStand, type Stand, type StandServer } from "./stand.ts";

const KEY = ".commander-probe-7f1c2b34-0a5d-4e6f-9b8c-1d2e3f4a5b6c";
let stand: Stand;
const probes = new Map<string, ProbeResult>();
const NAMES = ["apache", "go", "rclone"] as const;
const consentFor = (name: string) => probes.get(name)?.atomicCreate !== true;
const signal = () => new AbortController().signal;

async function profileOf(server: StandServer, probe: ProbeResult | null): Promise<ConnectionProfile> {
  const target = await targetDigest({ protocol: "webdav", host: "127.0.0.1", port: server.port, root: "/" });
  return ConnectionProfile.parse({
    protocol: "webdav", id: "5b568675-f842-4a96-83e0-78ae53d96024", name: server.name, host: "127.0.0.1", port: server.port, username: server.user, root: "/",
    tls: "required", tlsPin: { sha256: server.pin, certPem: server.certPem }, checkWindowConsent: false, secretRef: null, target, createdAt: "2026-11-29T00:00:00.000Z",
    probe: probe === null ? null : { ...probe, target },
  });
}

function providerOn(server: StandServer): WebdavProvider {
  let profile: ConnectionProfile | null = null;
  return createWebdavProvider({
    endpoint: DAV_ENDPOINT,
    config: { host: "127.0.0.1", port: server.port, root: "/", username: server.user, tlsPin: { sha256: server.pin, certPem: server.certPem } },
    secret: async () => ({ password: server.password }),
    access: (observed) => {
      profile ??= ConnectionProfile.parse({
        protocol: "webdav", id: "5b568675-f842-4a96-83e0-78ae53d96024", name: server.name, host: "127.0.0.1", port: server.port, username: server.user, root: "/",
        tls: "required", tlsPin: null, checkWindowConsent: consentFor(server.name), secretRef: null, target: "0".repeat(64), createdAt: "2026-11-29T00:00:00.000Z",
        probe: probes.has(server.name) ? { ...probes.get(server.name)!, target: "0".repeat(64) } : null,
      });
      return writeAccess(profile, observed);
    },
  });
}


describeHeavy("WebDAV, heavy runs", () => {
  beforeAll(async () => {
    stand = await upStand();
    for (const name of NAMES) {
      const server = stand[name];
      const outcome = await createWebdavChecker().probe({ profile: await profileOf(server, null), secret: { password: server.password }, probeKey: KEY, signal: signal() });
      probes.set(name, { at: "2026-11-29T00:00:00.000Z", target: "0".repeat(64), ...outcome.observed! });
    }
  }, 300_000);
  afterAll(async () => { await stand?.down(); }, 120_000);
  for (const name of NAMES) {
    it(`${name}: 1 GiB both ways, SHA-256 equals the literal, nothing but the file on the server`, async () => {
      const provider = providerOn(stand[name]);
      try {
        const dir = parsePosix(`/heavy-${name}`);
        await provider.mkdir(dir, signal());
        await roundTripGiB({
          label: `WebDAV ${name}`, remote: provider, remoteEndpoint: DAV_ENDPOINT, remoteDir: dir,
          // The owner's probe (beforeAll) leaves its own marker objects on a server that cannot delete conditionally (Go, rclone): the
          // run reports them as probe objects and checks that the transfer itself left nothing.
          leftovers: async () => (await treeLeftovers(provider, { segments: [] }, [`heavy-${name}/gib.bin`])).filter((path) => !path.startsWith(".commander-probe-")),
          extra: async () => ({ probeObjects: (await treeLeftovers(provider, { segments: [] }, [])).filter((path) => path.startsWith(".commander-probe-")) }),
        });
      } finally { provider.close(); }
    }, 1_800_000);
  }

  it("apache, atomic mode: 100 files of 64 KiB in one plan, the time per file", async () => {
    const provider = providerOn(stand.apache);
    try {
      const dir = parsePosix("/heavy-apache-many");
      await provider.mkdir(dir, signal());
      await manyFiles({
        label: "WebDAV apache atomic", remote: provider, remoteEndpoint: DAV_ENDPOINT, remoteDir: dir, count: 100,
        leftovers: async () => (await treeLeftovers(provider, dir, [])).filter((path) => !/^f-\d{3}\.bin$/.test(path)),
      });
    } finally { provider.close(); }
  }, 600_000);
});
