import { describe, expect, it, test, vi } from "vitest";
import { CommanderError } from "./errors.ts";
import { JobRunner } from "./job-runner.ts";
import type { Checkpoint } from "./job-store.ts";
import { planDigest, type OperationJob, type OperationPlan, type PlanItem } from "./model.ts";
import { buildPlan, type PlannerDeps } from "./planner.ts";
import { parsePosix } from "./path.ts";
import { reconcileItem, tempNameFor, type Location } from "./reconcile.ts";
import { FakeProvider } from "./testing/fake-provider.ts";
import { MemoryJobStore } from "./testing/memory-job-store.ts";

const SHA_ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const NOW = new Date("2026-11-28T00:00:00.000Z");
const date = NOW.toISOString();
const bytes = (text: string) => new TextEncoder().encode(text);
const signal = () => new AbortController().signal;
const targetPath = parsePosix("/d/a.txt");
const JOB = "223e4567-e89b-42d3-a456-426614174000";

async function movePlan(provider: FakeProvider): Promise<OperationPlan> {
  const deps: PlannerDeps = {
    provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-00000000002c",
    limits: { maxItems: 10, maxDepth: 4 }, protectedPathsFor: () => [],
  };
  return buildPlan({
    kind: "move", initiator: { kind: "owner" }, sources: [{ endpoint: "host:x", path: parsePosix("/a.txt") }],
    targetDir: { endpoint: "host:x", path: parsePosix("/d") }, newName: null, conflictPolicy: "ask", verify: "size",
  }, deps, signal());
}

// --- review 4: a move whose direct publication is proven removes the source only through finishMove ---

async function restartedMove(sourceAfter: "unchanged" | "changed") {
  const provider = new FakeProvider("host:x");
  provider.dropCapability("rename");
  provider.enableDirectWrites();
  await provider.mkdir(parsePosix("/d"), signal());
  provider.put(parsePosix("/a.txt"), bytes("abc"), "1000");
  const plan = await movePlan(provider);
  // The upload completed (the answer was lost): the target holds the bytes, the source is where it was.
  provider.put(targetPath, bytes("abc"), "2000");
  if (sourceAfter === "changed") provider.put(parsePosix("/a.txt"), bytes("abcd"), "3000");
  const store = new MemoryJobStore();
  const job: OperationJob = {
    id: JOB, plan, state: "interrupted", awaitsOwner: false, currentItem: 0, pendingConflict: null, error: null,
    progress: { itemsDone: 0, itemsTotal: 1, bytesDone: "0", bytesTotal: "3" }, items: [{ outcome: "pending", error: null }],
    createdAt: date, updatedAt: date,
  };
  await store.create(job);
  await store.checkpoint({
    jobId: JOB, itemIndex: 0, phase: "copying", bytesDone: "3", tempPath: null, targetPath, expectTarget: "absent", verified: null,
    commitIntent: { kind: "direct", target: targetPath, uploadId: null, size: "3", sha256: SHA_ABC },
  });
  const runner = new JobRunner({
    store, provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-0000000000a1",
    chunkBytes: 1024, retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  await runner.recover();
  const done = await vi.waitFor(async () => {
    const found = (await store.get(JOB))!;
    expect(["completed", "failed", "unknown"]).toContain(found.state);
    return found;
  });
  return { done, provider };
}
const targetPathLiteral = [97, 98, 99];

describe("move + direct publication, answer lost, restart", () => {
  it("proven publication and an unchanged source: the source is removed (through finishMove)", async () => {
    const { done, provider } = await restartedMove("unchanged");
    expect(done.state).toBe("completed");
    expect(done.items[0]).toEqual({ outcome: "done", error: null });
    expect(provider.contents(parsePosix("/a.txt"))).toBeNull();
    expect(provider.contents(targetPath)).toEqual(new Uint8Array(targetPathLiteral));
  });
  it("proven publication but the source changed: the source stays byte for byte and the item carries the 2a note", async () => {
    const { done, provider } = await restartedMove("changed");
    expect(done.state).toBe("completed");
    expect(done.items[0]).toEqual({ outcome: "done", error: "Source changed; source retained" });
    expect(provider.contents(parsePosix("/a.txt"))).toEqual(new Uint8Array([97, 98, 99, 100]));
    expect(provider.contents(targetPath)).toEqual(new Uint8Array(targetPathLiteral));
  });
});

// --- review 5 and 8: proof by the target first, cleanup always, abortDirect is mandatory ---

function restart(opts: {
  intent: Checkpoint["commitIntent"]; target?: string | null; sourceMissing?: boolean; uploads?: string[]; withAbort?: boolean;
}) {
  const to = new FakeProvider("host:to");
  to.enableDirectWrites();
  for (const id of opts.uploads ?? []) to.openUploads.add(id);
  if (opts.target != null) to.put(targetPath, bytes(opts.target), "2");
  if (opts.withAbort === false) (to as { abortDirect?: unknown }).abortDirect = undefined;
  const from = new FakeProvider("host:from");
  if (!opts.sourceMissing) from.put(parsePosix("/a.bin"), bytes("abc"), "1");
  const item: PlanItem = {
    source: { endpoint: "host:from", path: parsePosix("/a.bin") }, target: { endpoint: "host:to", path: targetPath },
    kind: "file", fingerprint: { size: "3", mtimeNs: "1" }, expectTarget: "absent",
  };
  const plan = { kind: "copy", conflictPolicy: "ask", verify: "size" } as unknown as OperationPlan;
  const checkpoint: Checkpoint = {
    jobId: JOB, itemIndex: 0, phase: "copying", bytesDone: "3", tempPath: null, targetPath, expectTarget: "absent", verified: null,
    commitIntent: opts.intent,
  };
  const abort = opts.withAbort === false ? null : vi.spyOn(to, "abortDirect");
  const source: Location = { provider: from, path: parsePosix("/a.bin") };
  const run = () => reconcileItem(checkpoint, source, { provider: to, path: targetPath }, item, plan,
    { signal: signal(), chunkBytes: 1024, call: (call) => call() }, async () => {});
  return { run, to, abort };
}
const full = { kind: "direct", target: targetPath, uploadId: "up-1", size: "3", sha256: SHA_ABC } as const;
const opening = { kind: "direct", target: targetPath, uploadId: "up-1" } as const;

describe("direct recovery: the proof by the target comes first and does not depend on the source", () => {
  it("a vanished source does not block the proof of a published target", async () => {
    const s = restart({ intent: full, target: "abc", sourceMissing: true, uploads: ["up-1"] });
    await expect(s.run()).resolves.toBe("done");
    expect([...s.to.openUploads]).toEqual([]);
  });
  it("a changed target in the opening phase still gets the upload cleaned before the unknown exit", async () => {
    const s = restart({ intent: opening, target: "zzz", uploads: ["up-1"] });
    await expect(s.run()).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(s.abort).toHaveBeenCalledWith(targetPath, "up-1", expect.anything(), tempNameFor(JOB, 0), { completeIntent: false });
    expect([...s.to.openUploads]).toEqual([]);
  });
  it("cleanup does not depend on the proof: an unproven full intent is cleaned too", async () => {
    const s = restart({ intent: full, target: "xyz", uploads: ["up-1"] });
    await expect(s.run()).rejects.toMatchObject({ code: "outcome_unknown" });
    expect([...s.to.openUploads]).toEqual([]);
  });
  it("a failing cleanup does not undo a proven publication", async () => {
    const s = restart({ intent: full, target: "abc", uploads: ["up-1"] });
    vi.spyOn(s.to, "abortDirect").mockRejectedValue(new CommanderError("connection_failed", "offline"));
    await expect(s.run()).resolves.toBe("done");
  });
});

describe("a direct provider without abortDirect is not trusted (review 8)", () => {
  it("restart is unknown, never success, even when the target holds the intended bytes", async () => {
    const s = restart({ intent: full, target: "abc", withAbort: false });
    await expect(s.run()).rejects.toMatchObject({ code: "outcome_unknown" });
  });
  it("a copy to such a provider is refused before any write", async () => {
    const from = new FakeProvider("host:from");
    const to = new FakeProvider("host:to");
    to.enableDirectWrites();
    (to as { abortDirect?: unknown }).abortDirect = undefined;
    await to.mkdir(parsePosix("/d"), signal());
    from.put(parsePosix("/a.txt"), bytes("abc"), "1");
    const unsigned: Omit<OperationPlan, "digest"> = {
      id: "123e4567-e89b-42d3-a456-426614174077", createdAt: date, initiator: { kind: "owner" }, kind: "copy",
      sourceEndpoint: "host:from", targetEndpoint: "host:to", targetDir: { endpoint: "host:to", path: parsePosix("/d") },
      items: [{
        source: { endpoint: "host:from", path: parsePosix("/a.txt") }, target: { endpoint: "host:to", path: targetPath },
        kind: "file", fingerprint: { size: "3", mtimeNs: "1" }, expectTarget: "absent",
      }],
      route: "relay-server", conflictPolicy: "ask", verify: "size", totalBytes: "3",
    };
    const store = new MemoryJobStore();
    const runner = new JobRunner({
      store, provider: (id) => (id === "host:from" ? from : to), now: () => NOW, uuid: () => "00000000-0000-4000-8000-0000000000a2",
      chunkBytes: 1024, retryDelay: vi.fn(async () => {}), onEvent: () => {},
    });
    const { id } = await runner.submit({ ...unsigned, digest: await planDigest(unsigned) });
    const job = await vi.waitFor(async () => {
      const found = (await store.get(id))!;
      expect(["completed", "failed", "unknown"]).toContain(found.state);
      return found;
    });
    expect(job.state).toBe("failed");
    expect(to.calls.filter((c) => ["openWrite", "write", "commit"].includes(c.op))).toEqual([]);
  });
});

// --- review 7: the way of publishing is saved before openWrite; no invented tempPath for a direct write ---

async function directCopy(setup: (to: FakeProvider, store: MemoryJobStore) => void) {
  const from = new FakeProvider("host:from");
  const to = new FakeProvider("host:to");
  to.enableDirectWrites(0);
  await to.mkdir(parsePosix("/d"), signal());
  from.put(parsePosix("/a.txt"), bytes("abc"), "1");
  const unsigned: Omit<OperationPlan, "digest"> = {
    id: "123e4567-e89b-42d3-a456-426614174078", createdAt: date, initiator: { kind: "owner" }, kind: "copy",
    sourceEndpoint: "host:from", targetEndpoint: "host:to", targetDir: { endpoint: "host:to", path: parsePosix("/d") },
    items: [{
      source: { endpoint: "host:from", path: parsePosix("/a.txt") }, target: { endpoint: "host:to", path: targetPath },
      kind: "file", fingerprint: { size: "3", mtimeNs: "1" }, expectTarget: "absent",
    }],
    route: "relay-server", conflictPolicy: "ask", verify: "size", totalBytes: "3",
  };
  const store = new MemoryJobStore();
  setup(to, store);
  const runner = new JobRunner({
    store, provider: (id) => (id === "host:from" ? from : to), now: () => NOW, uuid: () => "00000000-0000-4000-8000-0000000000a3",
    chunkBytes: 1024, retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  const { id } = await runner.submit({ ...unsigned, digest: await planDigest(unsigned) });
  const job = await vi.waitFor(async () => {
    const found = (await store.get(id))!;
    expect(["completed", "failed", "unknown"]).toContain(found.state);
    return found;
  });
  return { job, to, store, from };
}

describe("direct write: the opening window", () => {
  it("the way of publishing is saved before openWrite creates anything, and no temp path is recorded", async () => {
    const log: string[] = [];
    const seen: Checkpoint[] = [];
    const { job } = await directCopy((to, store) => {
      to.delay = async (op) => { log.push("op:" + op); };
      const original = store.checkpoint.bind(store);
      vi.spyOn(store, "checkpoint").mockImplementation(async (checkpoint) => {
        seen.push(structuredClone(checkpoint));
        if (checkpoint.commitIntent?.kind === "direct") log.push(`cp:direct:${checkpoint.commitIntent.uploadId}`);
        await original(checkpoint);
      });
    });
    expect(job.state).toBe("completed");
    expect(log.indexOf("cp:direct:null")).toBeGreaterThanOrEqual(0);
    expect(log.indexOf("cp:direct:null")).toBeLessThan(log.indexOf("op:openWrite"));
    expect(seen.find((checkpoint) => checkpoint.commitIntent)?.commitIntent).toEqual({ kind: "direct", target: targetPath, uploadId: null, openedAt: date });
    expect(seen.every((checkpoint) => checkpoint.tempPath === null)).toBe(true);
  });

  it("a lost openWrite answer: restart aborts uploads of the target (uploadId null) and never touches a foreign object with the temp-like name", async () => {
    let lastCheckpoint: Checkpoint | null = null;
    const { job, to, store } = await directCopy((fake, jobStore) => {
      // A foreign empty object that happens to carry the name a temp file of this job would have.
      fake.put(parsePosix("/d/.commander-123e4567-e89b-42d3-a456-426614174078-0.part"), new Uint8Array(), "5");
      fake.failOn.push({
        op: "openWrite", path: targetPath, times: 1, error: new CommanderError("outcome_unknown", "openWrite answer lost"),
      });
      const original = jobStore.checkpoint.bind(jobStore);
      vi.spyOn(jobStore, "checkpoint").mockImplementation(async (checkpoint) => { lastCheckpoint = structuredClone(checkpoint); await original(checkpoint); });
    });
    expect(job.state).toBe("unknown");
    expect(lastCheckpoint).toMatchObject({ commitIntent: { kind: "direct", uploadId: null }, tempPath: null });
    const abort = vi.spyOn(to, "abortDirect");
    const item = job.plan.items[0]!;
    const source: Location = { provider: new FakeProvider("host:from"), path: parsePosix("/a.txt") };
    (source.provider as FakeProvider).put(parsePosix("/a.txt"), bytes("abc"), "1");
    await expect(reconcileItem(lastCheckpoint!, source, { provider: to, path: targetPath }, item, job.plan,
      { signal: signal(), chunkBytes: 1024, call: (call) => call() }, async () => {})).resolves.toBe("pending");
    expect(abort).toHaveBeenCalledWith(targetPath, null, expect.anything(), tempNameFor((lastCheckpoint as unknown as Checkpoint).jobId, 0), { openedAt: date, completeIntent: false });
    expect(to.contents(parsePosix("/d/.commander-123e4567-e89b-42d3-a456-426614174078-0.part"))).toEqual(new Uint8Array());
    void store;
  });
});

// --- review 9: a batch rename checks the capability before its first move ---

test("capability rename revoked after the plan of a batch rename → failed unsupported/capability_rename, 0 rename calls", async () => {
  const provider = new FakeProvider("host:x");
  await provider.mkdir(parsePosix("/s"), signal());
  provider.put(parsePosix("/s/a.txt"), bytes("1"), "10");
  provider.put(parsePosix("/s/b.txt"), bytes("2"), "10");
  const deps: PlannerDeps = {
    provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-00000000002d",
    limits: { maxItems: 10, maxDepth: 4 }, protectedPathsFor: () => [],
  };
  const plan = await buildPlan({
    kind: "rename", initiator: { kind: "owner" },
    sources: [{ endpoint: "host:x", path: parsePosix("/s/a.txt") }, { endpoint: "host:x", path: parsePosix("/s/b.txt") }],
    targetDir: null, newName: null, conflictPolicy: "ask", verify: "size", pattern: { template: "[N]_x", counter: { start: 1, step: 1, width: 1 } },
  }, deps, signal());
  provider.dropCapability("rename");
  provider.calls.length = 0;
  const store = new MemoryJobStore();
  const runner = new JobRunner({
    store, provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-0000000000a4",
    chunkBytes: 1024, retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  const { id } = await runner.submit(plan);
  const job = await vi.waitFor(async () => {
    const found = (await store.get(id))!;
    expect(["completed", "failed", "unknown"]).toContain(found.state);
    return found;
  });
  expect(job.state).toBe("failed");
  expect(job.error).toMatchObject({ code: "unsupported", reason: "capability_rename" });
  expect(provider.calls.filter((c) => c.op === "rename")).toEqual([]);
  expect(provider.contents(parsePosix("/s/a.txt"))).toEqual(new Uint8Array([49]));
  expect(provider.contents(parsePosix("/s/b.txt"))).toEqual(new Uint8Array([50]));
});
