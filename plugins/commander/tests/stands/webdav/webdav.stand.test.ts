// Task 10 (S28) on real servers: the shared provider suite on Apache mod_dav, Go x/net/webdav and rclone, the owner's probe
// of each, the recursive DELETE that is the reason a directory is never removed, and a copy through the job runner.
// Runs only with COMMANDER_STAND=webdav (tests/stands/README.md).
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ConnectionProfile, targetDigest, writeAccess, type ProbeResult } from "../../../src/core/connection-profile.ts";
import { compareDirs } from "../../../src/core/compare.ts";
import { JobRunner } from "../../../src/core/job-runner.ts";
import { planDigest, type Fingerprint, type OperationPlan } from "../../../src/core/model.ts";
import { parsePosix } from "../../../src/core/path.ts";
import { FakeProvider } from "../../../src/core/testing/fake-provider.ts";
import { MemoryJobStore } from "../../../src/core/testing/memory-job-store.ts";
import { runProviderConformance, type MakeProvider } from "../../../src/adapters/bb/testing/provider-conformance.ts";
import { DAV_ENDPOINT } from "../../../src/adapters/bb/testing/webdav-kit.ts";
import { createWebdavChecker } from "../../../src/adapters/bb/webdav-probe.ts";
import { createWebdavProvider, type WebdavProvider } from "../../../src/adapters/bb/webdav-provider.ts";
import type { DavHooks } from "../../../src/adapters/bb/webdav-client.ts";
import { upStand, type Stand, type StandServer } from "./stand.ts";

const signal = () => new AbortController().signal;
const KEY = ".commander-probe-7f1c2b34-0a5d-4e6f-9b8c-1d2e3f4a5b6c";
let stand: Stand;
const probes = new Map<string, ProbeResult>();
const NAMES = ["apache", "go", "rclone"] as const;
/** Where the probe did not prove every guarantee the owner has to consent to the check window before anything is written. */
const consentFor = (name: string) => probes.get(name)?.atomicCreate !== true;

async function profileOf(server: StandServer, probe: ProbeResult | null): Promise<ConnectionProfile> {
  const target = await targetDigest({ protocol: "webdav", host: "127.0.0.1", port: server.port, root: "/" });
  return ConnectionProfile.parse({
    protocol: "webdav", id: "5b568675-f842-4a96-83e0-78ae53d96024", name: server.name, host: "127.0.0.1", port: server.port, username: server.user, root: "/",
    tls: "required", tlsPin: { sha256: server.pin, certPem: server.certPem }, checkWindowConsent: false, secretRef: null, target, createdAt: "2026-11-29T00:00:00.000Z",
    probe: probe === null ? null : { ...probe, target },
  });
}

function providerOn(server: StandServer, hooks?: DavHooks, root = "/"): WebdavProvider {
  let profile: ConnectionProfile | null = null;
  return createWebdavProvider({
    endpoint: DAV_ENDPOINT,
    config: { host: "127.0.0.1", port: server.port, root, username: server.user, tlsPin: { sha256: server.pin, certPem: server.certPem } },
    secret: async () => ({ password: server.password }),
    access: (observed) => {
      profile ??= ConnectionProfile.parse({
        ...JSON.parse(JSON.stringify({
          protocol: "webdav", id: "5b568675-f842-4a96-83e0-78ae53d96024", name: server.name, host: "127.0.0.1", port: server.port, username: server.user, root: "/",
          tls: "required", tlsPin: null, checkWindowConsent: consentFor(server.name), secretRef: null, target: "0".repeat(64), createdAt: "2026-11-29T00:00:00.000Z",
          probe: probes.has(server.name) ? { ...probes.get(server.name)!, target: "0".repeat(64) } : null,
        })),
      });
      return writeAccess(profile, observed);
    },
    hooks,
  });
}

beforeAll(async () => {
  stand = await upStand();
  for (const name of NAMES) {
    const server = stand[name];
    const outcome = await createWebdavChecker().probe({
      profile: await profileOf(server, null), secret: { password: server.password }, probeKey: KEY, signal: signal(),
    });
    console.log(`probe ${name}:`, JSON.stringify({ observed: outcome.observed, steps: outcome.steps, cleanup: outcome.cleanup }));
    probes.set(name, { at: "2026-11-29T00:00:00.000Z", target: "0".repeat(64), ...outcome.observed! });
  }
}, 300_000);
afterAll(async () => { await stand?.down(); }, 120_000);

describe("the owner's probe on the real servers", () => {
  it("Apache mod_dav honours If-None-Match, If on PUT, MOVE (source and destination) and DELETE, and its ETag turns strong a second after a change: atomic create, replace and delete", () => {
    expect(probes.get("apache")).toMatchObject({ atomicCreate: true, atomicReplace: true, atomicDelete: true, keepsTime: true });
  });
  it("Go x/net/webdav has ETags but ignores If-None-Match and answers every If with 412: nothing is proven, writes need the owner's consent, nothing is removed", () => {
    expect(probes.get("go")).toMatchObject({ atomicCreate: false, atomicReplace: false, atomicDelete: false, keepsTime: false });
  });
  it("rclone has ETags and honours no condition: nothing is proven, writes need the owner's consent, nothing is removed; X-OC-Mtime keeps the time", () => {
    expect(probes.get("rclone")).toMatchObject({ atomicCreate: false, atomicReplace: false, atomicDelete: false, keepsTime: true });
  });
});

let counter = 0;
for (const name of NAMES) {
  const make: MakeProvider = async (tls) => {
    const server = stand[name];
    let held: Promise<void> | null = null;
    const root = parsePosix(`/conformance-${name}-${++counter}`);
    const gate = { hold: () => { let release!: () => void; held = new Promise<void>((resolve) => { release = resolve; }); return release; } };
    const hooks: DavHooks = { beforeRequest: async () => { const waiting = held; held = null; await waiting; } };
    if (tls) {
      const provider = createWebdavProvider({
        endpoint: DAV_ENDPOINT,
        config: { host: "127.0.0.1", port: tls.server.port, root: "/", username: server.user, tlsPin: { sha256: tls.wrongPin, certPem: tls.server.certPem } },
        secret: async () => ({ password: server.password }), access: () => ({ state: "atomic", write: true, window: false, atomicReplace: true }), hooks,
      });
      return { provider, root, requests: () => provider.requests(), gate, close: async () => provider.close() };
    }
    const provider = providerOn(server, hooks);
    await provider.mkdir(root, signal());
    return { provider, root, requests: () => provider.requests(), gate, close: async () => provider.close() };
  };
  const base = ["list", "stat", "read", "write", "mkdir", "rename", "remove", "seek"] as const;
  runProviderConformance(`WebdavProvider on ${name}`, make, {
    // A file is removed only where the probe proved a conditional DELETE (Apache), and a replacement needs every condition too.
    caps: name === "apache" ? [...base, "atomicReplace"] : base.filter((capability) => capability !== "remove"),
    // Without a conditional DELETE a temp that is aborted stays on the server, and the abort says so.
    leavesTemp: name !== "apache",
    fullListing: true,
    // Apache's ETag is weak for a second after a change: replacing a file written a moment ago is refused, not done.
    freshVersionUnproven: name === "apache",
    caseSensitive: true, tls: true, preservesMtime: name !== "go", removesDirectories: false,
  });

  describe(`${name}: what the stand shows beyond the shared suite`, () => {
    it("DELETE of a non-empty collection is recursive on the server, so the provider refuses a directory before sending anything", async () => {
      const server = stand[name];
      const provider = providerOn(server);
      const dir = parsePosix(`/recursive-${name}`);
      await provider.mkdir(dir, signal());
      await provider.mkdir(parsePosix(`/recursive-${name}/sub`), signal());
      const session = await provider.openWrite(parsePosix(`/recursive-${name}/sub/f.txt`), { tempName: { t: ".r.part" }, size: "1" }, signal());
      await session.write(0n, new TextEncoder().encode("x"), signal());
      await session.commit({ replace: false, expectTarget: null }, signal());
      const sent: string[] = [];
      const watched = providerOn(server, { beforeRequest: ({ method }) => { sent.push(method); } });
      await expect(watched.remove(dir, { kind: "dir" }, signal())).rejects.toMatchObject({ code: "unsupported", reason: "capability_remove" });
      expect(sent).toEqual([]);
      expect(Buffer.from(await provider.read(parsePosix(`/recursive-${name}/sub/f.txt`), 0n, 1, null, signal())).toString()).toBe("x");
      // The reason: the server itself deletes the whole tree with one DELETE.
      const auth = "Basic " + Buffer.from(`${server.user}:${server.password}`).toString("base64");
      const answered = await fetch(`http://127.0.0.1:${server.plainPort}/recursive-${name}/`, { method: "DELETE", headers: { authorization: auth } });
      expect(answered.status).toBeLessThan(300);
      expect((await fetch(`http://127.0.0.1:${server.plainPort}/recursive-${name}/sub/f.txt`, { headers: { authorization: auth } })).status).toBe(404);
      provider.close();
      watched.close();
    });

    it.skipIf(name !== "apache")("a file written more than a second ago is replaced for real: its ETag is strong by then, so the replacement is done, not refused", async () => {
      const server = stand[name];
      const provider = providerOn(server);
      const dir = parsePosix(`/replace-${name}`);
      await provider.mkdir(dir, signal());
      const target = { segments: [...dir.segments, { t: "f.txt" }] };
      const write = async (text: string, tempName: string, replace: boolean, expectTarget: Fingerprint | null) => {
        const session = await provider.openWrite(target, { tempName: { t: tempName }, size: String(text.length) }, signal());
        await session.write(0n, new TextEncoder().encode(text), signal());
        await session.commit({ replace, expectTarget, ...(replace ? { expectTargetProof: "version" as const } : {}) }, signal());
      };
      await write("old", ".r1.part", false, null);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const planned = await provider.stat(target, signal());
      expect(planned?.version).toBeDefined();
      await write("new", ".r2.part", true, { size: planned!.size, mtimeNs: planned!.mtimeNs, version: planned!.version! });
      expect(Buffer.from(await provider.read(target, 0n, 3, null, signal())).toString()).toBe("new");
      provider.close();
    });

    it("names are kept byte for byte: spaces, '&', '#', '%', NFD, a name of 255 bytes", async () => {
      const server = stand[name];
      const provider = providerOn(server);
      const dir = parsePosix(`/names-${name}`);
      await provider.mkdir(dir, signal());
      const names = ["a b.txt", "x&y.txt", "h#sh.txt", "p%ct.txt", "é.txt", "я".repeat(127) + "a"];
      for (const [index, text] of names.entries()) {
        const target = { segments: [...dir.segments, { t: text }] };
        const session = await provider.openWrite(target, { tempName: { t: `.n${index}.part` }, size: "1" }, signal());
        await session.write(0n, new TextEncoder().encode("n"), signal());
        await session.commit({ replace: false, expectTarget: null }, signal());
      }
      const listed = (await provider.list(dir, { cursor: null, limit: 100 }, signal())).entries.map((entry) => ("t" in entry.name ? entry.name.t : "?")).sort();
      expect(listed).toEqual([...names].sort());
      provider.close();
    });

    it("a copy of 3 MiB through the job runner matches by SHA-256, leaves no temp, and the sync of the pair is equal only where the server kept the time", async () => {
      const server = stand[name];
      const provider = providerOn(server);
      const dir = parsePosix(`/copy-${name}`);
      await provider.mkdir(dir, signal());
      const content = new Uint8Array(3 * 1024 * 1024);
      for (let i = 0; i < content.length; i += 997) content[i] = i % 251;
      const mtime = "1700000000500000000";
      const from = new FakeProvider("host:from");
      from.put(parsePosix("/a.bin"), content, mtime);
      const unsigned: Omit<OperationPlan, "digest"> = {
        id: "123e4567-e89b-42d3-a456-426614174301", createdAt: "2026-11-29T00:00:00.000Z", initiator: { kind: "owner" }, kind: "copy",
        sourceEndpoint: "host:from", targetEndpoint: DAV_ENDPOINT.id, targetDir: { endpoint: DAV_ENDPOINT.id, path: dir },
        items: [{
          source: { endpoint: "host:from", path: parsePosix("/a.bin") }, target: { endpoint: DAV_ENDPOINT.id, path: { segments: [...dir.segments, { t: "a.bin" }] } },
          kind: "file", fingerprint: { size: String(content.length), mtimeNs: mtime }, expectTarget: "absent",
        }],
        route: "relay-server", conflictPolicy: "ask", verify: "size", totalBytes: String(content.length),
      };
      const plan = { ...unsigned, digest: await planDigest(unsigned) };
      const store = new MemoryJobStore();
      let n = 0;
      const runner = new JobRunner({
        store, provider: (id) => (id === "host:from" ? from : provider), now: () => new Date("2026-11-29T00:00:00.000Z"),
        uuid: () => "223e4567-e89b-42d3-a456-" + String(++n).padStart(12, "0"), chunkBytes: 1024 * 1024, retryDelay: vi.fn(async () => {}), onEvent: () => {},
      });
      const { id } = await runner.submit(plan);
      const job = await vi.waitFor(async () => {
        const found = (await store.get(id))!;
        expect(["completed", "failed", "unknown"]).toContain(found.state);
        return found;
      }, { timeout: 60_000, interval: 100 });
      expect(job.state).toBe("completed");
      const read = await provider.read({ segments: [...dir.segments, { t: "a.bin" }] }, 0n, content.length, null, signal()).catch(async () => {
        const parts: Uint8Array[] = [];
        for (let offset = 0; offset < content.length; offset += 1024 * 1024) parts.push(await provider.read({ segments: [...dir.segments, { t: "a.bin" }] }, BigInt(offset), 1024 * 1024, null, signal()));
        return Buffer.concat(parts);
      });
      expect(createHash("sha256").update(read).digest("hex")).toBe(createHash("sha256").update(content).digest("hex"));
      const names = (await provider.list(dir, { cursor: null, limit: 100 }, signal())).entries.map((entry) => ("t" in entry.name ? entry.name.t : "?"));
      expect(names).toEqual(["a.bin"]);
      if (name === "apache") {
        // The reservation's secret (a dead property) is taken off before the MOVE: the published file does not carry it.
        const auth = "Basic " + Buffer.from(`${server.user}:${server.password}`).toString("base64");
        const shown = await fetch(`http://127.0.0.1:${server.plainPort}/copy-${name}/a.bin`, {
          method: "PROPFIND", headers: { authorization: auth, depth: "0", "content-type": "application/xml" },
          body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:commander:v1"><d:prop><c:secret/></d:prop></d:propfind>',
        });
        const answer = await shown.text();
        expect(answer).toMatch(/404 Not Found/);
        expect(answer).not.toMatch(/200 OK/);
      }
      const diff = await compareDirs(
        { provider: from, path: { segments: [] } }, { provider, path: dir }, { by: "size+mtime", limit: 100, mtimeToleranceMs: 0 }, signal(),
      );
      // Apache keeps the time in a property, rclone through X-OC-Mtime (when it honours it); Go keeps none.
      console.log(`${name}: copy time kept → same=${diff.same} differ=${diff.differ.length} keepsCopyTime=${provider.keepsCopyTime}`);
      expect(diff.same === 1).toBe(provider.keepsCopyTime);
      provider.close();
    }, 120_000);
  });
}
