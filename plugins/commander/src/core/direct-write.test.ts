import { describe, expect, it, test, vi } from "vitest";
import type { Checkpoint, DirectCommitIntent } from "./job-store.ts";
import { JobRunner } from "./job-runner.ts";
import type { Fingerprint, OperationPlan, PlanItem } from "./model.ts";
import { planDigest } from "./model.ts";
import { parsePosix } from "./path.ts";
import { reconcileItem, type Location } from "./reconcile.ts";
import { FakeProvider } from "./testing/fake-provider.ts";
import { MemoryJobStore } from "./testing/memory-job-store.ts";

// SHA-256 of "abc" and of "abcdefghij" (FIPS 180-2 vectors).
const SHA_ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const SHA_10 = "72399361da6a7754fec986dca5b7cbaf1c810a28ded4abaf56b2106d06cb78b0";
const date = "2026-11-28T00:00:00.000Z";
const bytes = (text: string) => new TextEncoder().encode(text);
const targetPath = parsePosix("/d/out.bin");

async function planFor(content: string) {
  const unsigned: Omit<OperationPlan, "digest"> = {
    id: "123e4567-e89b-42d3-a456-426614174001", createdAt: date, initiator: { kind: "owner" }, kind: "copy",
    sourceEndpoint: "host:from", targetEndpoint: "host:to", targetDir: { endpoint: "host:to", path: parsePosix("/d") },
    items: [{
      source: { endpoint: "host:from", path: parsePosix("/a.bin") }, target: { endpoint: "host:to", path: targetPath },
      kind: "file", fingerprint: { size: String(content.length), mtimeNs: "1" }, expectTarget: "absent",
    }],
    route: "relay-server", conflictPolicy: "ask", verify: "size", totalBytes: String(content.length),
  };
  return { ...unsigned, digest: await planDigest(unsigned) };
}

async function direct(content: string, over: { smallLimit?: number; lose?: boolean } = {}) {
  const from = new FakeProvider("host:from");
  const to = new FakeProvider("host:to");
  await to.mkdir(parsePosix("/d"), new AbortController().signal);
  from.put(parsePosix("/a.bin"), bytes(content), "1");
  to.enableDirectWrites(over.smallLimit ?? 8, over.lose ?? false);
  const log: string[] = [];
  to.delay = async (op) => { log.push("op:" + op); };
  const store = new MemoryJobStore();
  const saved: Checkpoint[] = [];
  const original = store.checkpoint.bind(store);
  vi.spyOn(store, "checkpoint").mockImplementation(async (checkpoint) => {
    saved.push(structuredClone(checkpoint));
    const intent = checkpoint.commitIntent;
    if (intent?.kind === "direct") log.push(intent.size === undefined ? "cp:opening" : "cp:full");
    await original(checkpoint);
  });
  const runner = new JobRunner({
    store, provider: (id) => (id === "host:from" ? from : to), now: () => new Date(date),
    uuid: () => "223e4567-e89b-42d3-a456-000000000001", chunkBytes: 4, retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  const plan = await planFor(content);
  const { id } = await runner.submit(plan);
  const job = await vi.waitFor(async () => {
    const found = (await store.get(id))!;
    expect(["completed", "failed", "unknown"]).toContain(found.state);
    return found;
  });
  return { job, to, from, log, saved, store, plan };
}

test("direct multipart write saves {target, uploadId} before the first part and the full intent before commit", async () => {
  const { job, to, log, saved } = await direct("abcdefghij");
  expect(job.state).toBe("completed");
  expect(to.contents(targetPath)).toEqual(bytes("abcdefghij"));
  const writes = log.indexOf("op:write");
  expect(log.indexOf("cp:opening")).toBeGreaterThanOrEqual(0);
  expect(log.indexOf("cp:opening", log.indexOf("op:openWrite"))).toBeLessThan(writes);
  expect(log.indexOf("cp:full")).toBeGreaterThan(log.lastIndexOf("op:write"));
  expect(log.indexOf("cp:full")).toBeLessThan(log.indexOf("op:commit"));
  const intents = saved.map((c) => c.commitIntent).filter((i): i is DirectCommitIntent => i?.kind === "direct");
  // Before openWrite the way of publishing is saved with uploadId null; once the upload exists its id follows, before part one.
  expect(intents[0]).toEqual({ kind: "direct", target: targetPath, uploadId: null, openedAt: date });
  expect(intents[1]).toEqual({ kind: "direct", target: targetPath, uploadId: "up-1", openedAt: date });
  expect(intents.at(-1)).toEqual({
    kind: "direct", target: targetPath, uploadId: "up-1", size: "10", sha256: SHA_10, evidence: "parts:3", openedAt: date,
  });
  expect(saved.filter((c) => c.commitIntent).every((c) => c.tempPath === null)).toBe(true);
  expect(to.openUploads.size).toBe(0);
});

test("a small direct write (PutObject-like) has uploadId null in both phases", async () => {
  const { job, saved } = await direct("abc");
  expect(job.state).toBe("completed");
  const intents = saved.map((c) => c.commitIntent).filter((i): i is DirectCommitIntent => i?.kind === "direct");
  expect(intents[0]).toEqual({ kind: "direct", target: targetPath, uploadId: null, openedAt: date });
  expect(intents.at(-1)).toMatchObject({ uploadId: null, size: "3", sha256: SHA_ABC });
});

test("a direct write needs no temp file: no temp entry exists and tempPath is never recorded", async () => {
  const { to, saved } = await direct("abcdefghij");
  expect(to.temporaryCount).toBe(0);
  // The name is only reserved before the provider says which kind of write it is; after that, no temp is recorded.
  const afterOpen = saved.slice(saved.findIndex((c) => c.commitIntent));
  expect(afterOpen.some((c) => c.tempPath !== null || c.tempFingerprint !== undefined)).toBe(false);
});

// --- restart after a lost commit response ---

const MTIME = "1732665600000000000";
function restart(opts: { intent: DirectCommitIntent; target?: string | null; targetMtime?: string; uploads?: string[] }) {
  const to = new FakeProvider("host:to");
  to.enableDirectWrites();
  for (const id of opts.uploads ?? []) to.openUploads.add(id);
  if (opts.target != null) to.put(targetPath, bytes(opts.target), opts.targetMtime ?? "2");
  const from = new FakeProvider("host:from");
  from.put(parsePosix("/a.bin"), bytes("abcdefghij"), MTIME);
  const item: PlanItem = {
    source: { endpoint: "host:from", path: parsePosix("/a.bin") }, target: { endpoint: "host:to", path: targetPath },
    kind: "file", fingerprint: { size: "10", mtimeNs: MTIME }, expectTarget: "absent",
  };
  const plan = { kind: "copy", conflictPolicy: "ask", verify: "size" } as unknown as OperationPlan;
  const checkpoint: Checkpoint = {
    jobId: "223e4567-e89b-42d3-a456-426614174000", itemIndex: 0, phase: "copying", bytesDone: "10", tempPath: null,
    targetPath, expectTarget: "absent", verified: null, commitIntent: opts.intent,
  };
  const saved: Checkpoint[] = [];
  const openWrite = vi.spyOn(to, "openWrite");
  const source: Location = { provider: from, path: parsePosix("/a.bin") };
  const run = () => reconcileItem(checkpoint, source, { provider: to, path: targetPath }, item, plan,
    { signal: new AbortController().signal, chunkBytes: 1024, call: (call) => call() }, async (c) => { saved.push(c); });
  return { run, to, openWrite, saved };
}
const full: DirectCommitIntent = { kind: "direct", target: targetPath, uploadId: "up-1", size: "10", sha256: SHA_10 };

describe("direct write: restart after a lost commit response", () => {
  it("is done when the target SHA-256 equals the intent, and aborts the leftover upload", async () => {
    const s = restart({ intent: full, target: "abcdefghij", uploads: ["up-1"] });
    expect(await s.run()).toBe("done");
    expect(s.saved.at(-1)).toMatchObject({ phase: "verified", verified: { size: "10", sha256: SHA_10 } });
    expect(s.openWrite).not.toHaveBeenCalled();
    expect([...s.to.openUploads]).toEqual([]);
  });
  it("is unknown for the same size and time but other bytes, with no second upload", async () => {
    const s = restart({ intent: full, target: "abcdefghiX", uploads: ["up-1"] });
    await expect(s.run()).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(s.openWrite).not.toHaveBeenCalled();
    expect(s.to.contents(targetPath)).toEqual(bytes("abcdefghiX"));
  });
  it("is unknown when the target is absent: commit may be in doubt, nothing is republished", async () => {
    const s = restart({ intent: full, target: null, uploads: ["up-1"] });
    await expect(s.run()).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(s.openWrite).not.toHaveBeenCalled();
  });
  it("opening phase: nothing was published, the upload is aborted and the item is retried from scratch", async () => {
    const s = restart({ intent: { kind: "direct", target: targetPath, uploadId: "up-1" }, target: null, uploads: ["up-1"] });
    expect(await s.run()).toBe("pending");
    expect([...s.to.openUploads]).toEqual([]);
    expect(s.to.contents(targetPath)).toBeNull();
  });
  it("opening phase with an unexpected target is unknown", async () => {
    const s = restart({ intent: { kind: "direct", target: targetPath, uploadId: null }, target: "zzz" });
    await expect(s.run()).rejects.toMatchObject({ code: "outcome_unknown" });
  });
});

test("a lost commit response in the runner leaves the item unknown with the intent saved, not a second upload", async () => {
  const { job, to, store } = await direct("abcdefghij", { lose: true });
  expect(job.state).toBe("unknown");
  expect(to.calls.filter((c) => c.op === "openWrite")).toHaveLength(1);
  const cp = await store.lastCheckpoint(job.id, 0);
  expect(cp?.commitIntent).toMatchObject({ kind: "direct", size: "10", sha256: SHA_10 });
});

test("the runner tells openWrite the total size it will write (a direct provider chooses single request or multipart by it)", async () => {
  const to = new FakeProvider("host:to");
  const from = new FakeProvider("host:from");
  await to.mkdir(parsePosix("/d"), new AbortController().signal);
  from.put(parsePosix("/a.bin"), bytes("abcdefghij"), "1");
  to.enableDirectWrites();
  const open = vi.spyOn(to, "openWrite");
  const store = new MemoryJobStore();
  const runner = new JobRunner({
    store, provider: (id) => (id === "host:from" ? from : to), now: () => new Date(date),
    uuid: () => "223e4567-e89b-42d3-a456-000000000009", chunkBytes: 4, retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  const { id } = await runner.submit(await planFor("abcdefghij"));
  await vi.waitFor(async () => expect((await store.get(id))!.state).toBe("completed"));
  expect(open.mock.calls[0]?.[1]).toMatchObject({ size: "10" });
});
