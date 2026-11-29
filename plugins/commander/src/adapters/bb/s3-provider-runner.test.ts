// The S3 provider under the real job runner: copy, sync, interrupted and lost writes, a plan that went stale.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compareDirs } from "../../core/compare.ts";
import type { Checkpoint } from "../../core/job-store.ts";
import { JobRunner } from "../../core/job-runner.ts";
import { planDigest, type OperationJob, type OperationPlan, type PlanItem } from "../../core/model.ts";
import { parsePosix } from "../../core/path.ts";
import { reconcileItem } from "../../core/reconcile.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { MemoryJobStore } from "../../core/testing/memory-job-store.ts";
import { startFakeS3, type FakeS3 } from "./testing/fake-s3-server.ts";
import { ATOMIC, S3_ENDPOINT, makeS3Provider } from "./testing/s3-kit.ts";

const date = "2026-11-28T00:00:00.000Z";
const MTIME = "1732665600123456789";
const MIB = 1024 * 1024;
const signal = () => new AbortController().signal;
const bytes = (text: string) => new TextEncoder().encode(text);
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const S3 = S3_ENDPOINT.id;

let fake: FakeS3;
beforeEach(async () => { fake = await startFakeS3(); });
afterEach(async () => { await fake.close(); });

async function copyPlan(size: number, mtime: string, uuid: string): Promise<OperationPlan> {
  const unsigned: Omit<OperationPlan, "digest"> = {
    id: uuid, createdAt: date, initiator: { kind: "owner" }, kind: "copy",
    sourceEndpoint: "host:from", targetEndpoint: S3, targetDir: { endpoint: S3, path: parsePosix("/d") },
    items: [{
      source: { endpoint: "host:from", path: parsePosix("/a.bin") }, target: { endpoint: S3, path: parsePosix("/d/a.bin") },
      kind: "file", fingerprint: { size: String(size), mtimeNs: mtime }, expectTarget: "absent",
    }],
    route: "relay-server", conflictPolicy: "ask", verify: "size", totalBytes: String(size),
  };
  return { ...unsigned, digest: await planDigest(unsigned) };
}

function setup(provider: ReturnType<typeof makeS3Provider>, content: Uint8Array, mtime = MTIME) {
  const from = new FakeProvider("host:from");
  from.put(parsePosix("/a.bin"), content, mtime);
  const store = new MemoryJobStore();
  let counter = 0;
  const runner = new JobRunner({
    store, provider: (id) => (id === "host:from" ? from : provider), now: () => new Date(date),
    uuid: () => "223e4567-e89b-42d3-a456-" + String(++counter).padStart(12, "0"), chunkBytes: 4 * MIB,
    retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  async function run(plan: OperationPlan): Promise<OperationJob> {
    const { id } = await runner.submit(plan);
    return vi.waitFor(async () => {
      const job = (await store.get(id))!;
      expect(["completed", "failed", "unknown"]).toContain(job.state);
      return job;
    }, { timeout: 60_000, interval: 50 });
  }
  return { from, store, run };
}

describe("copy then sync", () => {
  it("by size+mtime the copy and its source are equal: the mtime travels in x-amz-meta-mtime", async () => {
    const provider = makeS3Provider(fake);
    await provider.mkdir(parsePosix("/d"), signal());
    const { from, run } = setup(provider, bytes("abc"));
    const job = await run(await copyPlan(3, MTIME, "123e4567-e89b-42d3-a456-426614174101"));
    expect(job.state).toBe("completed");
    expect(fake.objects.get("d/a.bin")?.meta["mtime"]).toBe(MTIME);
    const diff = await compareDirs(
      { provider: from, path: { segments: [] } }, { provider, path: parsePosix("/d") },
      { by: "size+mtime", limit: 100, mtimeToleranceMs: 0 }, signal(),
    );
    expect(diff.same).toBe(1);
    expect(diff.differ).toHaveLength(0);
    // The listing shows the kept time at the precision it was written with.
    const listed = (await provider.list(parsePosix("/d"), { cursor: null, limit: 10 }, signal())).entries[0];
    expect([listed.mtimeNs, listed.mtimePrecision]).toEqual([MTIME, "ns"]);
  });
});

describe("a write that is interrupted or loses its answer", () => {
  const big = () => { const data = new Uint8Array(40 * MIB); for (let i = 0; i < data.length; i += 4096) data[i] = (i / 4096) % 251; return data; };

  async function restart(setupResult: ReturnType<typeof setup>, jobId: string, item: PlanItem, plan: OperationPlan, provider: ReturnType<typeof makeS3Provider>) {
    const checkpoint = (await setupResult.store.lastCheckpoint(jobId, 0)) as Checkpoint;
    const target = { provider, path: parsePosix("/d/a.bin") };
    const source = { provider: setupResult.from, path: parsePosix("/a.bin") };
    return reconcileItem(checkpoint, source, target, item, plan, { signal: signal(), chunkBytes: MIB, call: (call) => call() }, async () => {});
  }

  it("upload cut after part 2 of 3 → outcome_unknown; the restart aborts it, the retry leaves one object and no incomplete upload", async () => {
    let cut = true;
    const provider = makeS3Provider(fake, {
      hooks: { beforeRequest: ({ method, query }) => { if (cut && method === "PUT" && query["partNumber"] === "3") throw new ConnectionReset(); } },
    });
    await provider.mkdir(parsePosix("/d"), signal());
    const content = big();
    const world = setup(provider, content);
    const plan = await copyPlan(content.length, MTIME, "123e4567-e89b-42d3-a456-426614174102");
    const job = await world.run(plan);
    expect(job.state).toBe("unknown");
    expect(job.items[0].outcome).toBe("unknown");
    expect(fake.uploads.size).toBe(1);
    expect(fake.objects.has("d/a.bin")).toBe(false);
    cut = false;
    await expect(restart(world, job.id, plan.items[0], plan, provider)).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(fake.uploads.size).toBe(0);
    const retried = await world.run(await copyPlan(content.length, MTIME, "123e4567-e89b-42d3-a456-426614174103"));
    expect(retried.state).toBe("completed");
    expect([...fake.objects.keys()].filter((key) => key.startsWith("d/a.bin"))).toEqual(["d/a.bin"]);
    expect(sha(fake.objects.get("d/a.bin")!.body)).toBe(sha(content));
    expect(fake.uploads.size).toBe(0);
  }, 60_000);

  it("lost CompleteMultipartUpload response + restart → done only by SHA-256 of the target", async () => {
    const lossy = await startFakeS3({ fault: ({ method, query }) => (method === "POST" && query.has("uploadId") ? "drop-after" : undefined) });
    try {
      const provider = makeS3Provider(lossy);
      await provider.mkdir(parsePosix("/d"), signal());
      const content = new Uint8Array(17 * MIB).fill(7);
      const world = setup(provider, content);
      const plan = await copyPlan(content.length, MTIME, "123e4567-e89b-42d3-a456-426614174104");
      const job = await world.run(plan);
      expect(job.state).toBe("unknown");
      // The server applied the completion: the target holds the bytes. Only their SHA-256 can say so.
      expect(lossy.body("d/a.bin")?.length).toBe(content.length);
      const opened = lossy.objects.size;
      expect(await restart(world, job.id, plan.items[0], plan, provider)).toBe("done");
      expect(lossy.objects.size).toBe(opened);
      expect(lossy.uploads.size).toBe(0);
    } finally {
      await lossy.close();
    }
  }, 60_000);

  it("lost PutObject response + restart with other bytes of the same size → unknown, no second upload", async () => {
    const lossy = await startFakeS3({ fault: ({ method, query }) => (method === "PUT" && !query.has("uploadId") ? "drop-after" : undefined) });
    try {
      const provider = makeS3Provider(lossy);
      const world = setup(provider, bytes("abc"));
      const plan = await copyPlan(3, MTIME, "123e4567-e89b-42d3-a456-426614174105");
      // The marker for "d" is not needed on S3 (no directory has to exist); the fault only hits PutObject, so skip mkdir.
      const job = await world.run(plan);
      expect(job.state).toBe("unknown");
      lossy.put("d/a.bin", "xyz", { mtime: MTIME });
      const puts = lossy.requests.filter((request) => request.method === "PUT").length;
      await expect(restart(world, job.id, plan.items[0], plan, provider)).rejects.toMatchObject({ code: "outcome_unknown" });
      expect(lossy.requests.filter((request) => request.method === "PUT")).toHaveLength(puts);
      expect(lossy.body("d/a.bin")).toBe("xyz");
    } finally {
      await lossy.close();
    }
  });
});

class ConnectionReset extends Error {
  constructor() { super("connection reset"); this.name = "Error"; Object.assign(this, { code: "ECONNRESET" }); }
}

describe("a plan that went stale", () => {
  it("delete of object \"x\" planned before \"x/y\" appeared does not run: nothing is deleted", async () => {
    const etag = fake.put("x", "OBJ");
    const provider = makeS3Provider(fake, { access: ATOMIC });
    const planned = (await provider.stat(parsePosix("/x"), signal()))!;
    fake.put("x/y", "CHILD");
    const unsigned: Omit<OperationPlan, "digest"> = {
      id: "123e4567-e89b-42d3-a456-426614174106", createdAt: date, initiator: { kind: "owner" }, kind: "delete",
      sourceEndpoint: S3, targetEndpoint: null, targetDir: null,
      items: [{ source: { endpoint: S3, path: parsePosix("/x") }, target: null, kind: "file", fingerprint: { size: planned.size, mtimeNs: planned.mtimeNs, version: etag }, expectTarget: null }],
      route: "same-endpoint", conflictPolicy: "ask", verify: "size", totalBytes: "0",
    };
    const store = new MemoryJobStore();
    const runner = new JobRunner({
      store, provider: () => provider, now: () => new Date(date), uuid: () => "223e4567-e89b-42d3-a456-000000000099",
      chunkBytes: MIB, retryDelay: vi.fn(async () => {}), onEvent: () => {},
    });
    const { id } = await runner.submit({ ...unsigned, digest: await planDigest(unsigned) });
    const job = await vi.waitFor(async () => {
      const found = (await store.get(id))!;
      expect(["completed", "failed", "unknown", "awaiting_decision"]).toContain(found.state);
      return found;
    });
    expect(job.items[0].outcome).not.toBe("done");
    expect([...fake.objects.keys()].sort()).toEqual(["x", "x/y"]);
  });
});
