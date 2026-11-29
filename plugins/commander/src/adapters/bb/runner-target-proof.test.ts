// The runner hands a provider the state of the target observed at execution (the target did not change since this execution began)
// and says whether that state is also proven against the PLAN or the conflict's target (expectTargetProof). Through the real runner.
import { afterEach, describe, expect, it, vi } from "vitest";
import { JobRunner } from "../../core/job-runner.ts";
import { planDigest, type Fingerprint, type JobState, type OperationJob, type OperationPlan } from "../../core/model.ts";
import { parsePosix } from "../../core/path.ts";
import { tempNameFor } from "../../core/reconcile.ts";
import { createHash } from "node:crypto";
import type { FileProvider } from "../../core/provider.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { MemoryJobStore } from "../../core/testing/memory-job-store.ts";
import { startFakeDav, type FakeDav, type FakeDavOptions } from "./testing/fake-webdav-server.ts";
import { startFakeS3, type FakeS3 } from "./testing/fake-s3-server.ts";
import { ATOMIC as DAV_ATOMIC, DAV_ENDPOINT, makeDavProvider } from "./testing/webdav-kit.ts";
import { ATOMIC as S3_ATOMIC, S3_ENDPOINT, makeS3Provider } from "./testing/s3-kit.ts";

const date = "2026-11-29T00:00:00.000Z";
const signal = () => new AbortController().signal;
const bytes = (text: string) => new TextEncoder().encode(text);
const MTIME = "1732665600000000000";
const servers: { close(): Promise<void> }[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });

async function planOf(endpoint: string, expectTarget: Fingerprint | "absent", policy: "overwrite" | "ask", uuid: string): Promise<OperationPlan> {
  const unsigned: Omit<OperationPlan, "digest"> = {
    id: uuid, createdAt: date, initiator: { kind: "owner" }, kind: "copy",
    sourceEndpoint: "host:from", targetEndpoint: endpoint, targetDir: { endpoint, path: parsePosix("/d") },
    items: [{
      source: { endpoint: "host:from", path: parsePosix("/a.bin") }, target: { endpoint, path: parsePosix("/d/a.bin") },
      kind: "file", fingerprint: { size: "3", mtimeNs: MTIME }, expectTarget,
    }],
    route: "relay-server", conflictPolicy: policy, verify: "size", totalBytes: "3",
  };
  return { ...unsigned, digest: await planDigest(unsigned) };
}

function world(target: FileProvider) {
  const from = new FakeProvider("host:from");
  from.put(parsePosix("/a.bin"), bytes("new"), MTIME);
  const store = new MemoryJobStore();
  let counter = 0;
  const newRunner = () => new JobRunner({
    store, provider: (id) => (id === "host:from" ? from : target), now: () => new Date(date),
    uuid: () => "323e4567-e89b-42d3-a456-" + String(++counter).padStart(12, "0"), chunkBytes: 1024 * 1024,
    retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  const runner = newRunner();
  const at = (id: string, state: JobState): Promise<OperationJob> => vi.waitFor(async () => {
    const job = (await store.get(id))!;
    expect(job.state).toBe(state);
    return job;
  }, { timeout: 30_000, interval: 50 });
  return { runner, newRunner, store, at };
}

async function dav(options: FakeDavOptions = {}): Promise<{ fake: FakeDav; provider: ReturnType<typeof makeDavProvider> }> {
  const fake = await startFakeDav({ deadProperties: true, ocMtime: true, ...options });
  servers.push(fake);
  const provider = makeDavProvider(fake, { access: DAV_ATOMIC });
  await provider.mkdir(parsePosix("/d"), signal());
  return { fake, provider };
}
const publishingMoves = (fake: FakeDav) => fake.log.filter((entry) => entry.method === "MOVE" && entry.headers.destination?.endsWith("/d/a.bin"));

describe("WebDAV under the runner", () => {
  it("a plan without a version or a hash, a target that has a strong ETag now with the same size and time: refused before the publishing MOVE, the bytes stay", async () => {
    const { fake, provider } = await dav();
    fake.write("/d/a.bin", "old");
    const stat = (await provider.stat(parsePosix("/d/a.bin"), signal()))!;
    const { runner, at } = world(provider);
    const { id } = await runner.submit(await planOf(DAV_ENDPOINT.id, { size: stat.size, mtimeNs: stat.mtimeNs }, "overwrite", "323e4567-e89b-42d3-a456-426614174301"));
    const conflict = (await at(id, "awaiting_decision")).pendingConflict;
    expect([conflict?.reason, conflict?.detail]).toEqual(["target_changed", "version_unproven"]);
    expect(fake.read("/d/a.bin")?.toString()).toBe("old");
    expect(publishingMoves(fake)).toEqual([]);
    provider.close();
  });

  it("a plan that holds the version: the replacement goes through", async () => {
    const { fake, provider } = await dav();
    fake.write("/d/a.bin", "old");
    const stat = (await provider.stat(parsePosix("/d/a.bin"), signal()))!;
    expect(stat.version).toMatch(/^"/);
    const { runner, at } = world(provider);
    const { id } = await runner.submit(await planOf(DAV_ENDPOINT.id, { size: stat.size, mtimeNs: stat.mtimeNs, version: stat.version }, "overwrite", "323e4567-e89b-42d3-a456-426614174302"));
    expect((await at(id, "completed")).state).toBe("completed");
    expect(fake.read("/d/a.bin")?.toString()).toBe("new");
    provider.close();
  });

  it("a conflict decided after a version changed: the conflict's own version is the proof, the replacement goes through", async () => {
    const { fake, provider } = await dav();
    fake.write("/d/a.bin", "old");
    const planned = (await provider.stat(parsePosix("/d/a.bin"), signal()))!;
    fake.write("/d/a.bin", "mid-longer");
    const { runner, at } = world(provider);
    const { id } = await runner.submit(await planOf(DAV_ENDPOINT.id, { size: planned.size, mtimeNs: planned.mtimeNs, version: planned.version }, "ask", "323e4567-e89b-42d3-a456-426614174305"));
    const conflict = (await at(id, "awaiting_decision")).pendingConflict!;
    expect(conflict.target?.version).toBeDefined();
    expect(conflict.target?.version).not.toBe(planned.version);
    await runner.decide(id, { conflictId: conflict.id, action: "overwrite", applyTo: "this" });
    expect((await at(id, "completed")).state).toBe("completed");
    expect(fake.read("/d/a.bin")?.toString()).toBe("new");
    provider.close();
  });

  it("interrupted after prepared and resumed: the checkpoint's observed version is no proof against the plan, the replacement is refused", async () => {
    const { fake, provider } = await dav();
    fake.write("/d/a.bin", "old");
    const stat = (await provider.stat(parsePosix("/d/a.bin"), signal()))!;
    const { runner, newRunner, store, at } = world(provider);
    const plan = await planOf(DAV_ENDPOINT.id, { size: stat.size, mtimeNs: stat.mtimeNs }, "overwrite", "323e4567-e89b-42d3-a456-426614174306");
    const { id } = await runner.submit(plan, { awaitsOwner: true });
    await store.update(id, { state: "running", awaitsOwner: false, currentItem: 0, items: [{ outcome: "pending", error: null }],
      progress: { itemsDone: 0, itemsTotal: 1, bytesDone: "0", bytesTotal: "3" } }, "pending");
    // What an earlier run saved after "prepared": the target as observed then, with its ETag, and no proof.
    await store.checkpoint({
      jobId: id, itemIndex: 0, phase: "prepared", bytesDone: "0", tempPath: null, targetPath: parsePosix("/d/a.bin"),
      expectTarget: { size: stat.size, mtimeNs: stat.mtimeNs, version: stat.version }, verified: null,
    });
    await newRunner().recover();
    expect((await at(id, "awaiting_decision")).pendingConflict?.reason).toBe("target_changed");
    expect(fake.read("/d/a.bin")?.toString()).toBe("old");
    expect(publishingMoves(fake)).toEqual([]);
    provider.close();
  });

  it("resumed with a saved proof none while the plan now agrees on the version: the stricter proof wins, the replacement is refused", async () => {
    const { fake, provider } = await dav();
    fake.write("/d/a.bin", "old");
    const stat = (await provider.stat(parsePosix("/d/a.bin"), signal()))!;
    const { runner, newRunner, store, at } = world(provider);
    const plan = await planOf(DAV_ENDPOINT.id, { size: stat.size, mtimeNs: stat.mtimeNs, version: stat.version }, "overwrite", "323e4567-e89b-42d3-a456-426614174307");
    const { id } = await runner.submit(plan, { awaitsOwner: true });
    await store.update(id, { state: "running", awaitsOwner: false, currentItem: 0, items: [{ outcome: "pending", error: null }],
      progress: { itemsDone: 0, itemsTotal: 1, bytesDone: "0", bytesTotal: "3" } }, "pending");
    await store.checkpoint({
      jobId: id, itemIndex: 0, phase: "prepared", bytesDone: "0", tempPath: null, targetPath: parsePosix("/d/a.bin"),
      expectTarget: { size: stat.size, mtimeNs: stat.mtimeNs, version: stat.version }, expectTargetProof: "none", verified: null,
    });
    await newRunner().recover();
    expect((await at(id, "awaiting_decision")).pendingConflict?.reason).toBe("target_changed");
    expect(fake.read("/d/a.bin")?.toString()).toBe("old");
    expect(publishingMoves(fake)).toEqual([]);
    provider.close();
  });

  it("a checkpoint written before the proof existed (a lost commit answer, a saved ETag, no proof column): recovery works the proof out from the plan, the replacement is refused", async () => {
    const { fake, provider } = await dav();
    fake.write("/d/a.bin", "old");
    const stat = (await provider.stat(parsePosix("/d/a.bin"), signal()))!;
    const { runner, newRunner, store } = world(provider);
    const plan = await planOf(DAV_ENDPOINT.id, { size: stat.size, mtimeNs: stat.mtimeNs }, "overwrite", "323e4567-e89b-42d3-a456-426614174308");
    const { id } = await runner.submit(plan, { awaitsOwner: true });
    await store.update(id, { state: "running", awaitsOwner: false, currentItem: 0, items: [{ outcome: "pending", error: null }],
      progress: { itemsDone: 0, itemsTotal: 1, bytesDone: "3", bytesTotal: "3" } }, "pending");
    // The temp the earlier run left, with the content it meant to publish.
    const tempName = tempNameFor(id, 0) as { t: string };
    fake.write(`/d/${tempName.t}`, "new");
    const tempPath = { segments: [...parsePosix("/d").segments, tempName] };
    const tempStat = (await provider.stat(tempPath, signal()))!;
    await store.checkpoint({
      jobId: id, itemIndex: 0, phase: "copying", bytesDone: "3", tempPath, tempFingerprint: { size: tempStat.size, mtimeNs: tempStat.mtimeNs, ...(tempStat.version ? { version: tempStat.version } : {}) },
      targetPath: parsePosix("/d/a.bin"), expectTarget: { size: stat.size, mtimeNs: stat.mtimeNs, version: stat.version }, verified: null,
      commitIntent: { size: "3", sha256: createHash("sha256").update("new").digest("hex"), tempFingerprint: { size: tempStat.size, mtimeNs: tempStat.mtimeNs, ...(tempStat.version ? { version: tempStat.version } : {}) } },
    });
    await newRunner().recover();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(fake.read("/d/a.bin")?.toString()).toBe("old");
    expect(publishingMoves(fake)).toEqual([]);
    expect((await store.get(id))?.state).not.toBe("completed");
    provider.close();
  });

  it("a conflict observed without a version (a weak ETag) and then «overwrite» after the tag turned strong: refused, the bytes stay", async () => {
    const { fake, provider } = await dav({ weakEtag: 1500 });
    fake.write("/d/a.bin", "old");
    const { runner, at } = world(provider);
    const { id } = await runner.submit(await planOf(DAV_ENDPOINT.id, "absent", "ask", "323e4567-e89b-42d3-a456-426614174303"));
    const conflict = (await at(id, "awaiting_decision")).pendingConflict!;
    expect(conflict.reason).toBe("target_changed");
    expect(conflict.target?.version).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 1700));
    await runner.decide(id, { conflictId: conflict.id, action: "overwrite", applyTo: "this" });
    expect((await at(id, "awaiting_decision")).pendingConflict?.reason).toBe("target_changed");
    expect(fake.read("/d/a.bin")?.toString()).toBe("old");
    expect(publishingMoves(fake)).toEqual([]);
    provider.close();
  }, 60_000);
});

describe("S3 under the runner", () => {
  it("a plan without a version: an object changed between the runner's observation and the commit is refused (If-Match on the observed ETag)", async () => {
    const fake: FakeS3 = await startFakeS3();
    servers.push(fake);
    const provider = makeS3Provider(fake, { access: S3_ATOMIC });
    fake.put("d/a.bin", "old");
    const stat = (await provider.stat(parsePosix("/d/a.bin"), signal()))!;
    const opened = provider.openWrite.bind(provider);
    // After the runner observed the target and before the commit another writer replaces the object.
    provider.openWrite = async (path, opts, abort) => { fake.put("d/a.bin", "olx"); return opened(path, opts, abort); };
    const { runner, at } = world(provider);
    const { id } = await runner.submit(await planOf(S3_ENDPOINT.id, { size: stat.size, mtimeNs: stat.mtimeNs }, "overwrite", "323e4567-e89b-42d3-a456-426614174304"));
    expect((await at(id, "awaiting_decision")).pendingConflict?.reason).toBe("target_changed");
    expect(fake.body("d/a.bin")).toBe("olx");
    provider.close();
  });
});
