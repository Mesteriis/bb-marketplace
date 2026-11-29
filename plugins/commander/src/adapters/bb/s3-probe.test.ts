import { afterEach, describe, expect, it } from "vitest";
import { startFakeS3, type FakeS3 } from "./testing/fake-s3-server.ts";
import { s3Profile } from "./testing/s3-kit.ts";
import { createS3Checker } from "./s3-probe.ts";
import type { ConnectionProfile } from "../../core/connection-profile.ts";

const KEY = ".commander-probe-7f1c2b34-0a5d-4e6f-9b8c-1d2e3f4a5b6c";
const signal = () => new AbortController().signal;
let servers: FakeS3[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });

async function run(options: Parameters<typeof startFakeS3>[0] = {}, pin?: string | "wrong", hooks?: Parameters<typeof createS3Checker>[0], bind?: (fake: FakeS3) => void) {
  const fake = await startFakeS3(options);
  servers.push(fake);
  bind?.(fake);
  const base = await s3Profile(fake.port);
  const profile = { ...base, tlsPin: { sha256: pin === "wrong" ? "0".repeat(64) : fake.pin, certPem: fake.certPem } } as ConnectionProfile;
  const checker = createS3Checker(hooks);
  const outcome = await checker.probe({ profile, secret: { secretAccessKey: "s3cr3t-fixture" }, probeKey: KEY, signal: signal() });
  return { fake, outcome };
}

describe("owner profile_test of an S3 profile", () => {
  it("a server that honours conditions: atomic create and replace on PutObject and CompleteMultipartUpload, trial object removed", async () => {
    const { fake, outcome } = await run();
    expect(outcome.observed).toMatchObject({ server: "FakeS3/1", atomicCreate: true, atomicReplace: true, versioning: false });
    expect(outcome.steps).toEqual([
      { id: "versioning", ok: true }, { id: "keeps_time", ok: true }, { id: "put_create", ok: true }, { id: "put_replace", ok: true },
      { id: "complete_create", ok: true }, { id: "complete_replace", ok: true }, { id: "keeps_time_parts", ok: true }, { id: "delete_conditional", ok: false }, { id: "cleanup", ok: true },
    ]);
    expect(outcome.cleanup).toBe("removed");
    expect(fake.objects.size).toBe(0);
    expect(fake.uploads.size).toBe(0);
    expect(outcome.tls).toMatchObject({ sha256: fake.pin, selfSigned: true });
  });

  it("a server that ignores conditions (Garage-like): each publishing operation reported on its own, nothing atomic", async () => {
    const { fake, outcome } = await run({ conditions: "ignored" });
    expect(outcome.observed).toMatchObject({ atomicCreate: false, atomicReplace: false });
    expect(outcome.steps.filter((step) => !["versioning", "cleanup", "delete_conditional", "keeps_time", "keeps_time_parts"].includes(step.id))).toEqual([
      { id: "put_create", ok: false }, { id: "put_replace", ok: false }, { id: "complete_create", ok: false }, { id: "complete_replace", ok: false },
    ]);
    expect(outcome.cleanup).toBe("removed");
    expect(fake.objects.size).toBe(0);
    expect(fake.uploads.size).toBe(0);
  });

  it("the probe records whether the server gives back the time written with an object", async () => {
    const kept = await run();
    expect(kept.outcome.observed).toMatchObject({ keepsTime: true });
    expect(kept.outcome.steps).toContainEqual({ id: "keeps_time", ok: true });
    // A server that drops user metadata cannot keep the time of a copy: the probe says so and still cleans up its own object.
    const dropped = await run({ dropMetadata: true });
    expect(dropped.outcome.observed).toMatchObject({ keepsTime: false });
    expect(dropped.outcome.steps).toContainEqual({ id: "keeps_time", ok: false });
  });

  it("conditional DELETE is probed on its own: a server that honours it (AWS-like) is recorded, one that ignores it is not", async () => {
    expect((await run({ deleteConditions: "honored" })).outcome.observed).toMatchObject({ atomicDelete: true });
    const honored = await run({ deleteConditions: "honored" });
    expect(honored.outcome.steps).toContainEqual({ id: "delete_conditional", ok: true });
    expect(honored.fake.objects.size).toBe(0);
    expect((await run({})).outcome.observed).toMatchObject({ atomicDelete: false });
  });

  it("an object that already holds the probe's name is never overwritten and never removed: the probe stops before writing", async () => {
    const fake = await startFakeS3();
    servers.push(fake);
    fake.put(KEY, "somebody-elses-bytes");
    const base = await s3Profile(fake.port);
    const profile = { ...base, tlsPin: { sha256: fake.pin, certPem: fake.certPem } } as ConnectionProfile;
    await expect(createS3Checker().probe({ profile, secret: { secretAccessKey: "x" }, probeKey: KEY, signal: signal() })).rejects.toMatchObject({ code: "already_exists" });
    expect(fake.body(KEY)).toBe("somebody-elses-bytes");
    expect(fake.requests.filter((request) => ["PUT", "POST", "DELETE"].includes(request.method))).toHaveLength(0);
  });

  it("the same, on a server that ignores If-None-Match (the HEAD before the first write is what protects the object)", async () => {
    const fake = await startFakeS3({ conditions: "ignored" });
    servers.push(fake);
    fake.put(KEY, "somebody-elses-bytes");
    const base = await s3Profile(fake.port);
    const profile = { ...base, tlsPin: { sha256: fake.pin, certPem: fake.certPem } } as ConnectionProfile;
    await expect(createS3Checker().probe({ profile, secret: { secretAccessKey: "x" }, probeKey: KEY, signal: signal() })).rejects.toMatchObject({ code: "already_exists" });
    expect(fake.body(KEY)).toBe("somebody-elses-bytes");
  });

  it("a server that ignores conditional DELETE: after the probe's own object is gone, a replacement under the same key is NOT deleted", async () => {
    let fakeRef: FakeS3 | null = null;
    let replaced = false;
    const { fake, outcome } = await run({}, undefined, {
      // Right after the first DELETE of the object (the stale-condition one, which this server ignores) somebody else writes the key.
      hooks: { afterResponse: ({ method, query }) => { if (method === "DELETE" && query["uploadId"] === undefined && !replaced) { replaced = true; fakeRef?.put(KEY, "foreign-replacement"); } } },
    }, (made) => { fakeRef = made; });
    expect(fake.body(KEY)).toBe("foreign-replacement");
    expect(outcome.cleanup).toBe("left");
  });

  it("the first write loses a race: an object created between the HEAD and the PUT is not overwritten and not removed", async () => {
    let fakeRef: FakeS3 | null = null;
    const raced = await startFakeS3({
      intercept: (request) => {
        // The moment the probe's first PutObject arrives, somebody's object is already there.
        if (request.method === "PUT" && !request.query.has("uploadId") && !fakeRef!.objects.has(KEY)) fakeRef!.put(KEY, "created-in-between");
        return undefined;
      },
    });
    fakeRef = raced;
    servers.push(raced);
    const base = await s3Profile(raced.port);
    const profile = { ...base, tlsPin: { sha256: raced.pin, certPem: raced.certPem } } as ConnectionProfile;
    await expect(createS3Checker().probe({ profile, secret: { secretAccessKey: "x" }, probeKey: KEY, signal: signal() })).rejects.toMatchObject({ code: "already_exists" });
    expect(raced.body(KEY)).toBe("created-in-between");
  });

  it("a versioned bucket: the owner is told the versions of the trial object stay", async () => {
    const { outcome } = await run({ versioning: "Enabled" });
    expect(outcome.steps).toContainEqual({ id: "versions_left", ok: false });
  });

  it("writes only the confirmed probe key, and none of its requests names another key", async () => {
    const { fake } = await run();
    const writes = fake.requests.filter((request) => ["PUT", "POST", "DELETE"].includes(request.method));
    expect(writes.length).toBeGreaterThan(8);
    expect(new Set(writes.map((request) => request.path))).toEqual(new Set([`/bucket/${KEY}`]));
  });

  it("reports an enabled versioning for the owner's warning", async () => {
    const { outcome } = await run({ versioning: "Enabled" });
    expect(outcome.observed?.versioning).toBe(true);
  });

  it("a wrong pin fails before any request: tls_rejected, the server saw no credentials", async () => {
    const fake = await startFakeS3();
    servers.push(fake);
    const base = await s3Profile(fake.port);
    const profile = { ...base, tlsPin: { sha256: "0".repeat(64), certPem: fake.certPem } } as ConnectionProfile;
    await expect(createS3Checker().probe({ profile, secret: { secretAccessKey: "s3cr3t-fixture" }, probeKey: KEY, signal: signal() }))
      .rejects.toMatchObject({ code: "connection_failed", reason: "tls_rejected" });
    expect(fake.requests).toHaveLength(0);
  });

  it("an object that is not the probe's own at the end is left, not removed, and the owner is told", async () => {
    let completes = 0;
    let fakeRef: FakeS3 | null = null;
    const { fake, outcome } = await run({}, undefined, {
      hooks: {
        afterResponse: ({ method, query }) => {
          // After the last CompleteMultipartUpload someone else writes the same key.
          if (method === "POST" && query["uploadId"] !== undefined && ++completes === 3) fakeRef?.put(KEY, "foreign");
        },
      },
    }, (made) => { fakeRef = made; });
    expect(outcome.cleanup).toBe("left");
    expect(fake.body(KEY)).toBe("foreign");
    expect(outcome.steps.at(-1)).toEqual({ id: "cleanup", ok: false });
  });

  it("read-only keys: the first write is refused, nothing was created, and the answer is permission_denied", async () => {
    const fake = await startFakeS3({ intercept: (request) => (request.method === "PUT" ? { status: 403, body: "<Error><Code>AccessDenied</Code></Error>" } : undefined) });
    servers.push(fake);
    const base = await s3Profile(fake.port);
    const profile = { ...base, tlsPin: { sha256: fake.pin, certPem: fake.certPem } } as ConnectionProfile;
    await expect(createS3Checker().probe({ profile, secret: { secretAccessKey: "x" }, probeKey: KEY, signal: signal() })).rejects.toMatchObject({ code: "permission_denied" });
    expect(fake.objects.size).toBe(0);
  });
});

describe("the time of a copy must survive both publication paths", () => {
  it("a server that keeps metadata of a single PutObject but not of an upload in parts: keepsTime is false, and the parts step says so", async () => {
    const { outcome } = await run({ dropMultipartMetadata: true });
    expect(outcome.steps).toContainEqual({ id: "keeps_time", ok: true });
    expect(outcome.steps).toContainEqual({ id: "keeps_time_parts", ok: false });
    expect(outcome.observed).toMatchObject({ keepsTime: false });
  });

  it("the part path is read from the conditional publication, never from an extra unconditional one: someone else's object put on the key right before that step stays byte for byte", async () => {
    let fakeRef: FakeS3 | null = null;
    let completes = 0;
    const { fake, outcome } = await run({}, undefined, {
      hooks: { afterResponse: ({ method, query }) => { if (method === "POST" && query["uploadId"] !== undefined && ++completes === 3) fakeRef?.put(KEY, "somebody-elses-bytes"); } },
    }, (made) => { fakeRef = made; });
    expect(fake.body(KEY)).toBe("somebody-elses-bytes");
    // Exactly three completions were made (create-if-absent, stale, fresh): none for the time check.
    expect(completes).toBe(3);
    expect(outcome.cleanup).toBe("left");
  });

  it("when the conditional publication by parts did not happen (a server that refuses the fresh If-Match), the part path is not checked: keepsTime is absent, not false", async () => {
    const refusing = await startFakeS3({ intercept: (request) => (request.method === "POST" && request.query.has("uploadId") && request.headers["if-match"] !== undefined && request.headers["if-match"] !== '"stale"'
      ? { status: 412, body: "<Error><Code>PreconditionFailed</Code></Error>", headers: { "content-type": "application/xml" } } : undefined) });
    servers.push(refusing);
    const base = await s3Profile(refusing.port);
    const profile = { ...base, tlsPin: { sha256: refusing.pin, certPem: refusing.certPem } } as ConnectionProfile;
    const outcome = await createS3Checker().probe({ profile, secret: { secretAccessKey: "x" }, probeKey: KEY, signal: signal() });
    expect(outcome.steps.some((step) => step.id === "keeps_time_parts")).toBe(false);
    expect(outcome.observed).not.toHaveProperty("keepsTime");
  });

  it("both paths keep it: keepsTime is true; metadata dropped everywhere: false", async () => {
    const both = await run();
    expect(both.outcome.steps).toContainEqual({ id: "keeps_time_parts", ok: true });
    expect(both.outcome.observed).toMatchObject({ keepsTime: true });
    expect((await run({ dropMetadata: true })).outcome.observed).toMatchObject({ keepsTime: false });
  });
});

describe("keepsTime: false only when both checks ran; the time is read from our own publication", () => {
  const MTIME = "1700000000500000000";
  async function runWith(options: NonNullable<Parameters<typeof startFakeS3>[0]> & { onFake?: (fake: FakeS3) => void }) {
    const { onFake, ...serverOptions } = options;
    let fakeRef: FakeS3 | null = null;
    const fake = await startFakeS3({ ...serverOptions, intercept: (request) => serverOptions.intercept?.(request) ?? (hook(request, () => fakeRef!), undefined) });
    fakeRef = fake;
    servers.push(fake);
    onFake?.(fake);
    const base = await s3Profile(fake.port);
    const profile = { ...base, tlsPin: { sha256: fake.pin, certPem: fake.certPem } } as ConnectionProfile;
    return { fake, outcome: await createS3Checker().probe({ profile, secret: { secretAccessKey: "x" }, probeKey: KEY, signal: signal() }) };
  }
  // Replaces the key right before the Nth conditional HEAD (the reads of the time) is served.
  let swapAt = 0;
  let conditionalHeads = 0;
  const hook = (request: { method: string; headers: Record<string, string | string[] | undefined> }, fake: () => FakeS3) => {
    if (request.method === "HEAD" && request.headers["if-match"] !== undefined && request.headers["if-match"] !== '"stale"' && ++conditionalHeads === swapAt) {
      fake().put(KEY, "somebody-else", { mtime: MTIME });
    }
  };
  const refuseFreshComplete = (request: { method: string; query: URLSearchParams; headers: Record<string, string | string[] | undefined> }) =>
    request.method === "POST" && request.query.has("uploadId") && request.headers["if-match"] !== undefined && request.headers["if-match"] !== '"stale"'
      ? { status: 412, body: "<Error><Code>PreconditionFailed</Code></Error>", headers: { "content-type": "application/xml" } } : undefined;

  it("a single write that lost the time, and a server that refused the fresh If-Match (no part publication): keepsTime is absent, not false", async () => {
    swapAt = 0;
    const { outcome } = await runWith({ dropMetadata: true, intercept: refuseFreshComplete });
    expect(outcome.steps).toContainEqual({ id: "keeps_time", ok: false });
    expect(outcome.steps.some((step) => step.id === "keeps_time_parts")).toBe(false);
    expect(outcome.observed).not.toHaveProperty("keepsTime");
  });

  it("the key is replaced after our single write and before its metadata is read: not ours, so nothing is concluded (field absent)", async () => {
    swapAt = 1;
    conditionalHeads = 0;
    const { outcome } = await runWith({});
    expect(outcome.steps.some((step) => step.id === "keeps_time")).toBe(false);
    expect(outcome.observed).not.toHaveProperty("keepsTime");
  });

  it("the key is replaced after our publication by parts and before its metadata is read: absent too, and the foreign metadata is never used", async () => {
    swapAt = 2;
    conditionalHeads = 0;
    const { outcome } = await runWith({});
    expect(outcome.steps).toContainEqual({ id: "keeps_time", ok: true });
    expect(outcome.steps.some((step) => step.id === "keeps_time_parts")).toBe(false);
    expect(outcome.observed).not.toHaveProperty("keepsTime");
  });

  it("the ETag that binds the part-path read is the one the publication answered with, not one looked up afterwards: a swap right after the publication does not change the verdict", async () => {
    swapAt = 0;
    let completedFresh = false;
    let swapped = false;
    let fakeRef: FakeS3 | null = null;
    const { outcome } = await runWith({
      onFake: (made) => { fakeRef = made; },
      intercept: (request) => {
        if (request.method === "POST" && request.query.has("uploadId") && request.headers["if-match"] !== undefined && request.headers["if-match"] !== '"stale"') completedFresh = true;
        // Right after the fresh publication, before any lookup of its version: somebody else's object (other ETag, other time) takes the key.
        if (completedFresh && !swapped && request.method === "HEAD" && request.headers["if-match"] === undefined) {
          swapped = true;
          fakeRef!.put(KEY, "probe-7", { mtime: "1" });
        }
        return undefined;
      },
    });
    expect(swapped).toBe(true);
    // Our publication kept its time on both paths; the foreign object (time "1") must not turn that into a loss.
    expect(outcome.observed).toMatchObject({ keepsTime: true });
  });

  it("a swap right after the FIRST PutObject, before any lookup: the time check is skipped (no step, no field); a lookup of the version would read the swapper's", async () => {
    swapAt = 0;
    let fakeRef: FakeS3 | null = null;
    let putSeen = false;
    let swapped = false;
    const { outcome } = await runWith({
      onFake: (made) => { fakeRef = made; },
      intercept: (request) => {
        // The first PUT of the probe's key has been answered: the next request of any kind finds somebody else's object (other ETag, other time).
        if (putSeen && !swapped) { swapped = true; fakeRef!.put(KEY, "somebody-else", { mtime: "1" }); }
        if (request.method === "PUT" && !request.query.has("uploadId")) putSeen = true;
        return undefined;
      },
    });
    expect(swapped).toBe(true);
    expect(outcome.steps.some((step) => step.id === "keeps_time")).toBe(false);
    expect(outcome.observed).not.toHaveProperty("keepsTime");
  });

  it("a PutObject answer without an ETag: no keeps_time step and no keepsTime (the version is not looked up afterwards)", async () => {
    swapAt = 0;
    const { outcome } = await runWith({ omitPutEtag: true });
    expect(outcome.steps.some((step) => step.id === "keeps_time")).toBe(false);
    expect(outcome.observed).not.toHaveProperty("keepsTime");
  });

  it("both checks ran on our own publications: true when both keep it, false when either lost it", async () => {
    swapAt = 0;
    expect((await runWith({})).outcome.observed).toMatchObject({ keepsTime: true });
    expect((await runWith({ dropMultipartMetadata: true })).outcome.observed).toMatchObject({ keepsTime: false });
    expect((await runWith({ dropMetadata: true })).outcome.observed).toMatchObject({ keepsTime: false });
  });
});
