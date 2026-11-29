// Task 9 (S27) on real servers: the shared provider suite on MinIO and on Garage, the owner's probe, the keys MinIO
// refuses and Garage stores, a multipart copy and a sync. Runs only with COMMANDER_STAND=s3 (tests/stands/README.md).
import { ListMultipartUploadsCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ConnectionProfile, targetDigest, writeAccess, type ProbeResult } from "../../../src/core/connection-profile.ts";
import { compareDirs } from "../../../src/core/compare.ts";
import { JobRunner } from "../../../src/core/job-runner.ts";
import { planDigest, type Entry, type OperationPlan } from "../../../src/core/model.ts";
import { parsePosix } from "../../../src/core/path.ts";
import { aliasName } from "../../../src/core/s3-keys.ts";
import { FakeProvider } from "../../../src/core/testing/fake-provider.ts";
import { MemoryJobStore } from "../../../src/core/testing/memory-job-store.ts";
import { createS3Checker } from "../../../src/adapters/bb/s3-probe.ts";
import { createS3Provider, type S3Provider } from "../../../src/adapters/bb/s3-provider.ts";
import { runProviderConformance, type MakeProvider } from "../../../src/adapters/bb/testing/provider-conformance.ts";
import { S3_ENDPOINT } from "../../../src/adapters/bb/testing/s3-kit.ts";
import { upStand, type Stand, type StandServer } from "./stand.ts";

const signal = () => new AbortController().signal;
const MIB = 1024 * 1024;
let stand: Stand;
const probes = new Map<string, ProbeResult>();

async function profileOf(server: StandServer, consent: boolean): Promise<ConnectionProfile> {
  const target = await targetDigest({ protocol: "s3", host: "127.0.0.1", port: server.port, bucket: server.bucket });
  return ConnectionProfile.parse({
    protocol: "s3", id: "5b568675-f842-4a96-83e0-78ae53d96024", name: server.name, host: "127.0.0.1", port: server.port, username: server.accessKeyId,
    bucket: server.bucket, region: server.region, tls: "required", tlsPin: { sha256: server.pin, certPem: server.certPem }, checkWindowConsent: consent,
    secretRef: null, target, createdAt: "2026-11-28T00:00:00.000Z", probe: probes.get(server.name) ?? null,
  });
}

/** MinIO runs on its probe alone; Garage, whose probe is not atomic, writes only with the owner's consent. */
function accessFor(server: StandServer) {
  let profile: ConnectionProfile | null = null;
  return (observed: { server?: string | null }) => {
    profile ??= ConnectionProfile.parse({
      protocol: "s3", id: "5b568675-f842-4a96-83e0-78ae53d96024", name: server.name, host: "127.0.0.1", port: server.port, username: server.accessKeyId,
      bucket: server.bucket, region: server.region, tls: "required", tlsPin: null, checkWindowConsent: server.name === "garage", secretRef: null,
      target: "0".repeat(64), createdAt: "2026-11-28T00:00:00.000Z", probe: probes.has(server.name) ? { ...probes.get(server.name)!, target: "0".repeat(64) } : null,
    });
    return writeAccess(profile, observed);
  };
}

function providerOn(server: StandServer, hooks?: Parameters<typeof createS3Provider>[0]["hooks"]): S3Provider {
  return createS3Provider({
    endpoint: S3_ENDPOINT,
    config: { host: "127.0.0.1", port: server.port, bucket: server.bucket, region: server.region, accessKeyId: server.accessKeyId, tlsPin: { sha256: server.pin, certPem: server.certPem } },
    secret: async () => ({ secretAccessKey: server.secretAccessKey }),
    access: accessFor(server),
    hooks,
  });
}

beforeAll(async () => {
  stand = await upStand();
  for (const server of [stand.minio, stand.garage]) {
    const profile = await profileOf(server, false);
    const outcome = await createS3Checker().probe({
      profile, secret: { secretAccessKey: server.secretAccessKey }, probeKey: ".commander-probe-7f1c2b34-0a5d-4e6f-9b8c-1d2e3f4a5b6c", signal: signal(),
    });
    probes.set(server.name, { at: "2026-11-28T00:00:00.000Z", target: profile.target, ...outcome.observed! });
  }
}, 240_000);
afterAll(async () => { await stand?.down(); }, 120_000);

describe("the owner's probe on the real servers", () => {
  it("MinIO honours the conditions of PutObject and CompleteMultipartUpload", () => {
    expect(probes.get("minio")).toMatchObject({ atomicCreate: true, atomicReplace: true, versioning: false });
  });
  it("Garage 2.1.0 overwrites silently on both: nothing is atomic, so writes need the owner's consent", () => {
    expect(probes.get("garage")).toMatchObject({ atomicCreate: false, atomicReplace: false });
  });
});

let counter = 0;
for (const name of ["minio", "garage"] as const) {
  const make: MakeProvider = async (tls) => {
    const server = stand[name];
    let held: Promise<void> | null = null;
    const root = parsePosix(`/conformance-${name}-${++counter}-${Date.now()}`);
    const gate = { hold: () => { let release!: () => void; held = new Promise<void>((resolve) => { release = resolve; }); return release; } };
    const hooks = { beforeRequest: async () => { const waiting = held; held = null; await waiting; } };
    if (tls) {
      const provider = createS3Provider({
        endpoint: S3_ENDPOINT,
        config: { host: "127.0.0.1", port: tls.server.port, bucket: server.bucket, region: server.region, accessKeyId: server.accessKeyId, tlsPin: { sha256: tls.wrongPin, certPem: tls.server.certPem } },
        secret: async () => ({ secretAccessKey: server.secretAccessKey }), access: () => ({ state: "atomic", write: true, window: false, atomicReplace: true }), hooks,
      });
      return { provider, root, requests: () => provider.requests(), gate, close: async () => provider.close() };
    }
    const provider = providerOn(server, hooks);
    await provider.mkdir(root, signal());
    return { provider, root, requests: () => provider.requests(), gate, close: async () => provider.close() };
  };
  runProviderConformance(`S3Provider on ${name}`, make, {
    caps: name === "minio" ? ["list", "stat", "read", "write", "mkdir", "remove", "atomicReplace", "seek"] : ["list", "stat", "read", "write", "mkdir", "remove", "seek"],
    caseSensitive: true, tls: true, preservesMtime: true, fullListing: true,
  });

  describe(`${name}: what the stand shows beyond the shared suite`, () => {
    const prefix = () => `s27-${name}-${Date.now()}`;
    // MinIO (xl-single, 2025-09-07) lists the object "x" and hides the prefix "x/" while both exist, so the directory "x"
    // cannot be seen there at all; Garage keeps both. The name clash is exercised on Garage and on the in-memory server.
    it.skipIf(name === "minio")("keys \"x\" and \"x/y\": both listed, the object reads by its alias", async () => {
      const server = stand[name];
      const base = prefix();
      await server.admin.send(new PutObjectCommand({ Bucket: server.bucket, Key: `${base}/x`, Body: "OBJ" }));
      await server.admin.send(new PutObjectCommand({ Bucket: server.bucket, Key: `${base}/x/y`, Body: "CHILD" }));
      const provider = providerOn(server);
      const listed = (await provider.list(parsePosix(`/${base}`), { cursor: null, limit: 100 }, signal())).entries;
      expect(listed.map((entry) => [entry.kind, "t" in entry.name ? entry.name.t : "b"]).sort()).toEqual([["dir", "x"], ["file", "b"]]);
      expect(await provider.read({ segments: [{ t: base }, aliasName("x")] }, 0n, 3, null, signal())).toEqual(new TextEncoder().encode("OBJ"));
      provider.close();
    });

    it("a copy of 17 MiB goes by multipart, matches by SHA-256, leaves no incomplete upload, and a sync by size+mtime finds it equal", async () => {
      const server = stand[name];
      const base = prefix();
      const provider = providerOn(server);
      const content = new Uint8Array(17 * MIB);
      for (let i = 0; i < content.length; i += 997) content[i] = i % 251;
      const from = new FakeProvider("host:from");
      const mtime = "1732665600123456789";
      from.put(parsePosix("/a.bin"), content, mtime);
      const unsigned: Omit<OperationPlan, "digest"> = {
        id: "123e4567-e89b-42d3-a456-426614174301", createdAt: "2026-11-28T00:00:00.000Z", initiator: { kind: "owner" }, kind: "copy",
        sourceEndpoint: "host:from", targetEndpoint: S3_ENDPOINT.id, targetDir: { endpoint: S3_ENDPOINT.id, path: parsePosix(`/${base}`) },
        items: [{ source: { endpoint: "host:from", path: parsePosix("/a.bin") }, target: { endpoint: S3_ENDPOINT.id, path: parsePosix(`/${base}/a.bin`) }, kind: "file", fingerprint: { size: String(content.length), mtimeNs: mtime }, expectTarget: "absent" }],
        route: "relay-server", conflictPolicy: "ask", verify: "sha256", totalBytes: String(content.length),
      };
      const store = new MemoryJobStore();
      const runner = new JobRunner({ store, provider: (id) => (id === "host:from" ? from : provider), now: () => new Date("2026-11-28T00:00:00.000Z"), uuid: () => "223e4567-e89b-42d3-a456-000000000301", chunkBytes: 4 * MIB, retryDelay: vi.fn(async () => {}), onEvent: () => {} });
      const { id } = await runner.submit({ ...unsigned, digest: await planDigest(unsigned) });
      const job = await vi.waitFor(async () => { const found = (await store.get(id))!; expect(["completed", "failed", "unknown"]).toContain(found.state); return found; }, { timeout: 90_000, interval: 100 });
      expect(job.state).toBe("completed");
      const hash = createHash("sha256");
      for (let offset = 0n; offset < BigInt(content.length); offset += BigInt(4 * MIB)) hash.update(await provider.read(parsePosix(`/${base}/a.bin`), offset, 4 * MIB, null, signal()));
      expect(hash.digest("hex")).toBe(createHash("sha256").update(content).digest("hex"));
      const uploads = await server.admin.send(new ListMultipartUploadsCommand({ Bucket: server.bucket, Prefix: base }));
      expect(uploads.Uploads ?? []).toHaveLength(0);
      const diff = await compareDirs({ provider: from, path: { segments: [] } }, { provider, path: parsePosix(`/${base}`) }, { by: "size+mtime", limit: 10, mtimeToleranceMs: 0 }, signal());
      expect([diff.same, diff.differ.length]).toEqual([1, 0]);
      provider.close();
    }, 120_000);

    it("1500 keys, 3 written during paging: each pre-existing key listed exactly once", async () => {
      const server = stand[name];
      const base = prefix();
      const keys = Array.from({ length: 1500 }, (_, index) => `k${String(index).padStart(4, "0")}`);
      for (let at = 0; at < keys.length; at += 50) {
        await Promise.all(keys.slice(at, at + 50).map((key) => server.admin.send(new PutObjectCommand({ Bucket: server.bucket, Key: `${base}/${key}`, Body: "v" }))));
      }
      const provider = providerOn(server);
      const names: string[] = [];
      let cursor: string | null = null;
      let page = 0;
      do {
        const result: { entries: Entry[]; cursor: string | null } = await provider.list(parsePosix(`/${base}`), { cursor, limit: 1000 }, signal());
        names.push(...result.entries.map((entry) => ("t" in entry.name ? entry.name.t : "")));
        cursor = result.cursor;
        if (page++ === 0) for (const key of ["k0000a", "k0750a", "k1499a"]) await server.admin.send(new PutObjectCommand({ Bucket: server.bucket, Key: `${base}/${key}`, Body: "n" }));
      } while (cursor !== null);
      for (const key of keys) expect(names.filter((candidate) => candidate === key)).toHaveLength(1);
      expect(new Set(names).size).toBe(names.length);
      provider.close();
    }, 120_000);
  });
}

describe("Garage: keys that no path can name", () => {
  it("\"a//b\", \"./c\", \"../d\": one read-only other per unrepresentable prefix, never removed by a directory delete, alias without NUL, key bytes unchanged", async () => {
    const server = stand.garage;
    const base = `s27-garage-keys-${Date.now()}`;
    const keys = [`${base}/a//b`, `${base}/./c`, `${base}/../d`];
    for (const key of keys) await server.admin.send(new PutObjectCommand({ Bucket: server.bucket, Key: key, Body: key }));
    const provider = providerOn(server);
    const listed = (await provider.list(parsePosix(`/${base}`), { cursor: null, limit: 100 }, signal())).entries;
    expect(listed.map((entry) => entry.kind).sort()).toEqual(["dir", "other", "other"]);
    for (const entry of listed) if ("b" in entry.name) expect(Buffer.from(entry.name.b, "base64").includes(0)).toBe(false);
    await expect(provider.remove(parsePosix(`/${base}`), { kind: "dir" }, signal())).rejects.toMatchObject({ code: "is_a_directory" });
    for (const key of keys) {
      const body = await server.admin.send(new (await import("@aws-sdk/client-s3")).GetObjectCommand({ Bucket: server.bucket, Key: key }));
      expect(await body.Body!.transformToString()).toBe(key);
    }
    provider.close();
  });
});
