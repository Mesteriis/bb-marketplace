// The WebDAV provider under the real job runner: copy, sync, interrupted and lost writes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compareDirs } from "../../core/compare.ts";
import type { Checkpoint } from "../../core/job-store.ts";
import { JobRunner } from "../../core/job-runner.ts";
import { planDigest, type OperationJob, type OperationPlan, type PlanItem } from "../../core/model.ts";
import { parsePosix } from "../../core/path.ts";
import { reconcileItem } from "../../core/reconcile.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { MemoryJobStore } from "../../core/testing/memory-job-store.ts";
import { startFakeDav, type FakeDav, type FakeDavOptions } from "./testing/fake-webdav-server.ts";
import { ATOMIC, CREATE_ONLY, DAV_ENDPOINT, makeDavProvider } from "./testing/webdav-kit.ts";
import type { DavHooks } from "./webdav-client.ts";

const date = "2026-11-29T00:00:00.000Z";
const MTIME = "1732665600500000000";
const signal = () => new AbortController().signal;
const bytes = (text: string) => new TextEncoder().encode(text);
const DAV = DAV_ENDPOINT.id;
const servers: FakeDav[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });

async function start(options: FakeDavOptions = {}): Promise<FakeDav> {
  const fake = await startFakeDav({ deadProperties: true, ocMtime: true, ...options });
  servers.push(fake);
  return fake;
}

async function copyPlan(size: number, mtime: string, uuid: string): Promise<OperationPlan> {
  const unsigned: Omit<OperationPlan, "digest"> = {
    id: uuid, createdAt: date, initiator: { kind: "owner" }, kind: "copy",
    sourceEndpoint: "host:from", targetEndpoint: DAV, targetDir: { endpoint: DAV, path: parsePosix("/d") },
    items: [{
      source: { endpoint: "host:from", path: parsePosix("/a.bin") }, target: { endpoint: DAV, path: parsePosix("/d/a.bin") },
      kind: "file", fingerprint: { size: String(size), mtimeNs: mtime }, expectTarget: "absent",
    }],
    route: "relay-server", conflictPolicy: "ask", verify: "size", totalBytes: String(size),
  };
  return { ...unsigned, digest: await planDigest(unsigned) };
}

function setup(provider: ReturnType<typeof makeDavProvider>, content: Uint8Array, mtime = MTIME) {
  const from = new FakeProvider("host:from");
  from.put(parsePosix("/a.bin"), content, mtime);
  const store = new MemoryJobStore();
  let counter = 0;
  const runner = new JobRunner({
    store, provider: (id) => (id === "host:from" ? from : provider), now: () => new Date(date),
    uuid: () => "223e4567-e89b-42d3-a456-" + String(++counter).padStart(12, "0"), chunkBytes: 1024 * 1024,
    retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  async function run(plan: OperationPlan): Promise<OperationJob> {
    const { id } = await runner.submit(plan);
    return vi.waitFor(async () => {
      const job = (await store.get(id))!;
      expect(["completed", "failed", "unknown"]).toContain(job.state);
      return job;
    }, { timeout: 30_000, interval: 50 });
  }
  return { from, store, run, runner };
}

const diffOf = (from: FakeProvider, provider: ReturnType<typeof makeDavProvider>) => compareDirs(
  { provider: from, path: { segments: [] } }, { provider, path: parsePosix("/d") },
  { by: "size+mtime", limit: 100, mtimeToleranceMs: 0 }, signal(),
);

describe("copy then sync", () => {
  it("the time is kept in the property mtime-ns bound to the ETag: the copy and its source are equal at ns precision", async () => {
    const fake = await start();
    const provider = makeDavProvider(fake, { access: ATOMIC });
    await provider.mkdir(parsePosix("/d"), signal());
    const { from, run } = setup(provider, bytes("abc"));
    const job = await run(await copyPlan(3, MTIME, "123e4567-e89b-42d3-a456-426614174201"));
    expect(job.state).toBe("completed");
    expect(fake.read("/d/a.bin")?.toString()).toBe("abc");
    const diff = await diffOf(from, provider);
    expect([diff.same, diff.differ.length]).toEqual([1, 0]);
    const listed = (await provider.list(parsePosix("/d"), { cursor: null, limit: 10 }, signal())).entries[0];
    expect([listed.mtimeNs, listed.mtimePrecision]).toEqual([MTIME, "ns"]);
    expect(fake.list()).toEqual(["/d", "/d/a.bin"]);
    provider.close();
  });

  it("a server that keeps no time: the copy is written, the pair is not equal, and the provider says the time is not kept (sync: unknown)", async () => {
    const fake = await start({ deadProperties: false, ocMtime: false });
    const provider = makeDavProvider(fake, { access: ATOMIC });
    await provider.mkdir(parsePosix("/d"), signal());
    const { from, run } = setup(provider, bytes("abc"));
    expect((await run(await copyPlan(3, MTIME, "123e4567-e89b-42d3-a456-426614174202"))).state).toBe("completed");
    const diff = await diffOf(from, provider);
    expect([diff.same, diff.differ.length]).toEqual([0, 1]);
    expect(provider.keepsCopyTime).toBe(false);
    provider.close();
  });
});

describe("a write that is interrupted or loses its answer", () => {
  async function restart(world: ReturnType<typeof setup>, jobId: string, item: PlanItem, plan: OperationPlan, provider: ReturnType<typeof makeDavProvider>) {
    const checkpoint = (await world.store.lastCheckpoint(jobId, 0)) as Checkpoint;
    const target = { provider, path: parsePosix("/d/a.bin") };
    const source = { provider: world.from, path: parsePosix("/a.bin") };
    return reconcileItem(checkpoint, source, target, item, plan, { signal: signal(), chunkBytes: 1024 * 1024, call: (call) => call() }, async () => {});
  }

  it("the PUT of the temp is cut → outcome_unknown; the job's own retry finishes it with exactly one file and no temp", async () => {
    const fake = await start();
    const provider = makeDavProvider(fake, { access: ATOMIC });
    await provider.mkdir(parsePosix("/d"), signal());
    const content = new Uint8Array(300_000).fill(7);
    const world = setup(provider, content);
    fake.dropNextPutAfter(1000);
    const first = await world.run(await copyPlan(content.length, MTIME, "123e4567-e89b-42d3-a456-426614174203"));
    expect(first.state).toBe("unknown");
    expect(fake.exists("/d/a.bin")).toBe(false);
    // The ordinary way on: the retry of the same job (the unknown item is checked, then planned again), not a new plan.
    const retry = await world.runner.retryJob(first.id, { kind: "owner" });
    expect(retry.plan).not.toBeNull();
    const retried = await world.run(retry.plan!);
    expect(retried.state).toBe("completed");
    expect(fake.list()).toEqual(["/d", "/d/a.bin"]);
    expect(fake.read("/d/a.bin")?.length).toBe(content.length);
    provider.close();
  });

  it("a server without ETags: the answer of the temp's PUT is lost, the temp is replaced by other bytes of the same size → unknown, nothing renamed or removed", async () => {
    const fake = await start({ etag: "none" });
    let puts = 0;
    const hooks: DavHooks = { beforeRequest: ({ method }) => { if (method === "PUT" && ++puts === 2) fake.loseNextAnswer("PUT"); } };
    const provider = makeDavProvider(fake, { access: CREATE_ONLY, hooks });
    await provider.mkdir(parsePosix("/d"), signal());
    const world = setup(provider, bytes("abc"));
    const plan = await copyPlan(3, MTIME, "123e4567-e89b-42d3-a456-426614174205");
    const job = await world.run(plan);
    expect(job.state).toBe("unknown");
    const temps = fake.list().filter((path) => path.startsWith("/d/.commander-"));
    expect(temps).toHaveLength(1);
    // Another writer replaced it with other bytes of the same size, in the same second.
    fake.write(temps[0], "xyz");
    await expect(restart(world, job.id, plan.items[0], plan, provider)).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(fake.read(temps[0])?.toString()).toBe("xyz");
    expect(fake.exists("/d/a.bin")).toBe(false);
    provider.close();
  });

  it("the answer of the publishing MOVE is lost: the job is unknown, the file is there once, and the retry cannot prove it done (nothing planned) and never publishes a second one", async () => {
    const fake = await start();
    let moves = 0;
    // The first MOVE reserves the temp name; the second publishes.
    const hooks: DavHooks = { beforeRequest: ({ method }) => { if (method === "MOVE" && ++moves === 2) fake.loseNextAnswer("MOVE"); } };
    const provider = makeDavProvider(fake, { access: ATOMIC, hooks });
    await provider.mkdir(parsePosix("/d"), signal());
    const world = setup(provider, bytes("abc"));
    const plan = await copyPlan(3, MTIME, "123e4567-e89b-42d3-a456-426614174206");
    const job = await world.run(plan);
    expect(job.state).toBe("unknown");
    expect(fake.read("/d/a.bin")?.toString()).toBe("abc");
    const retry = await world.runner.retryJob(job.id, { kind: "owner" });
    // The target holds the right bytes, but nothing but a hash would prove that this item published them: the outcome stays
    // unknown, there is nothing to retry, and the owner decides. Never a second copy.
    expect(retry.plan).toBeNull();
    expect((await world.store.get(job.id))!.items[0].outcome).toBe("unknown");
    expect(fake.list()).toEqual(["/d", "/d/a.bin"]);
    expect(fake.log.filter((entry) => entry.method === "MOVE" && entry.headers.destination?.endsWith("/d/a.bin"))).toHaveLength(1);
    provider.close();
  });
});
