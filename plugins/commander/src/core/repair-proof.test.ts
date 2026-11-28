import { describe, expect, it, test, vi } from "vitest";
import type { Checkpoint } from "./job-store.ts";
import { JobRunner } from "./job-runner.ts";
import type { Entry, Fingerprint, OperationJob, OperationPlan, PlanItem, TimePrecision } from "./model.ts";
import { buildPlan, type PlannerDeps } from "./planner.ts";
import { parsePosix } from "./path.ts";
import { identityProven } from "./proof.ts";
import { matchesTarget, reconcileItem } from "./reconcile.ts";
import { FakeProvider } from "./testing/fake-provider.ts";
import { MemoryJobStore } from "./testing/memory-job-store.ts";

const NOW = new Date("2026-11-28T00:00:00.000Z");
const SEC = 1_000_000_000n;
const bytes = (text: string) => new TextEncoder().encode(text);
const signal = () => new AbortController().signal;
const obs = (over: Partial<Entry> & { sha256?: string }): Entry & { sha256?: string } => ({
  name: { t: "f" }, kind: "file", size: "3", mtimeNs: "5", mtimePrecision: "ns", mode: null, linkTarget: null, hidden: false, ...over,
});

describe("identityProven: size and mtime are a proof only when the fingerprint is not doubtful", () => {
  const expected: Fingerprint = { size: "3", mtimeNs: "5" };
  it.each<[string, Parameters<typeof obs>[0], Fingerprint, boolean]>([
    ["precise time, same size and time", {}, expected, true],
    ["precision unknown, same size and time, no version, no hash", { mtimePrecision: "unknown" }, expected, false],
    ["mtime null on both sides at precision min, no version, no hash", { mtimeNs: null, mtimePrecision: "min" }, { size: "3", mtimeNs: null }, false],
    ["precision unknown but equal versions", { mtimePrecision: "unknown", version: "\"v\"" }, { ...expected, version: "\"v\"" }, true],
    ["precision unknown, different versions", { mtimePrecision: "unknown", version: "\"w\"" }, { ...expected, version: "\"v\"" }, false],
    ["precision unknown but equal sha256", { mtimePrecision: "unknown", sha256: "a".repeat(64) }, { ...expected, sha256: "a".repeat(64) }, true],
    ["precision unknown, other sha256", { mtimePrecision: "unknown", sha256: "b".repeat(64) }, { ...expected, sha256: "a".repeat(64) }, false],
    ["a directory with null time is not doubtful", { kind: "dir", mtimeNs: null, mtimePrecision: "unknown" }, { size: "3", mtimeNs: null }, true],
    ["different size", { size: "4" }, expected, false],
  ])("%s → %s", (_name, entry, fingerprint, proven) => {
    expect(identityProven(obs(entry), fingerprint)).toBe(proven);
  });
});

describe("matchesTarget refuses a target whose time is missing without an independent proof (review 10)", () => {
  it("mtime null at precision min, no version, no hash → not the planned target", () => {
    expect(matchesTarget(obs({ mtimeNs: null, mtimePrecision: "min" }), { size: "3", mtimeNs: null })).toBe(false);
  });
  it("the same with a sha256 on both sides → the planned target", () => {
    const sha256 = "c".repeat(64);
    expect(matchesTarget(obs({ mtimeNs: null, mtimePrecision: "min", sha256 }), { size: "3", mtimeNs: null, sha256 })).toBe(true);
  });
});

// --- review 2: overwriteIfNewer uses the one order rule ---

async function overwriteIfNewer(precision: TimePrecision, sourceSeconds: number, targetSeconds: number) {
  const provider = new FakeProvider("host:x");
  provider.precision = precision;
  await provider.mkdir(parsePosix("/d"), signal());
  provider.put(parsePosix("/a.txt"), bytes("new"), String(BigInt(sourceSeconds) * SEC));
  provider.put(parsePosix("/d/a.txt"), bytes("old"), String(BigInt(targetSeconds) * SEC));
  const deps: PlannerDeps = {
    provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-000000000029",
    limits: { maxItems: 10, maxDepth: 4 }, protectedPathsFor: () => [],
  };
  const plan = await buildPlan({
    kind: "copy", initiator: { kind: "owner" }, sources: [{ endpoint: "host:x", path: parsePosix("/a.txt") }],
    targetDir: { endpoint: "host:x", path: parsePosix("/d") }, newName: null, conflictPolicy: "overwriteIfNewer", verify: "size",
  }, deps, signal());
  const store = new MemoryJobStore();
  const runner = new JobRunner({
    store, provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-0000000000dd",
    chunkBytes: 1024, retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  const { id } = await runner.submit(plan);
  const job = await vi.waitFor(async () => {
    const found = (await store.get(id))!;
    expect(["completed", "failed", "unknown", "awaiting_decision"]).toContain(found.state);
    return found;
  });
  return { job, provider };
}

describe("overwriteIfNewer at minute precision", () => {
  it("30 s apart is unknown: no overwrite, the target keeps its bytes, the owner is asked", async () => {
    const { job, provider } = await overwriteIfNewer("min", 1230, 1200);
    expect(job.state).toBe("awaiting_decision");
    expect(job.pendingConflict).toMatchObject({ reason: "exists" });
    expect(provider.contents(parsePosix("/d/a.txt"))).toEqual(new Uint8Array([111, 108, 100]));
  });
  it("90 s apart is newer: the target is replaced", async () => {
    const { job, provider } = await overwriteIfNewer("min", 1290, 1200);
    expect(job.state).toBe("completed");
    expect(provider.contents(parsePosix("/d/a.txt"))).toEqual(new Uint8Array([110, 101, 119]));
  });
  it("an older source is skipped as before", async () => {
    const { job, provider } = await overwriteIfNewer("ns", 1000, 2000);
    expect(job.state).toBe("completed");
    expect(job.items[0]?.outcome).toBe("skipped");
    expect(provider.contents(parsePosix("/d/a.txt"))).toEqual(new Uint8Array([111, 108, 100]));
  });
});

// --- review 2, restart side: the republication of a verified temp uses the same rule ---

describe("a restart republishes over a target only when the source is provably newer (overwriteIfNewer)", () => {
  async function restart(precision: TimePrecision, sourceSeconds: number, targetSeconds: number) {
    const source = new FakeProvider("host:src");
    const to = new FakeProvider("host:dst");
    to.precision = precision;
    source.precision = precision;
    source.put(parsePosix("/a.txt"), bytes("abc"), String(BigInt(sourceSeconds) * SEC));
    const tempPath = parsePosix("/.commander-223e4567-e89b-42d3-a456-426614174000-0.part");
    to.put(tempPath, bytes("abc"), String(BigInt(sourceSeconds) * SEC));
    to.put(parsePosix("/out.txt"), bytes("old"), String(BigInt(targetSeconds) * SEC));
    const tempFingerprint = { size: "3", mtimeNs: String(BigInt(sourceSeconds) * SEC) };
    const expectTarget: Fingerprint = { size: "3", mtimeNs: String(BigInt(targetSeconds) * SEC) };
    const item: PlanItem = {
      source: { endpoint: "host:ffffffff", path: parsePosix("/a.txt") }, target: { endpoint: "host:eeeeeeee", path: parsePosix("/out.txt") },
      kind: "file", fingerprint: { size: "3", mtimeNs: String(BigInt(sourceSeconds) * SEC) }, expectTarget,
    };
    const plan = { kind: "copy", conflictPolicy: "overwriteIfNewer", verify: "size" } as unknown as OperationPlan;
    const checkpoint: Checkpoint = {
      jobId: "223e4567-e89b-42d3-a456-426614174000", itemIndex: 0, phase: "copying", bytesDone: "3", tempPath, tempFingerprint,
      targetPath: parsePosix("/out.txt"), expectTarget, verified: null,
      commitIntent: { size: "3", sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", tempFingerprint },
    };
    const rename = vi.spyOn(to, "rename");
    const run = () => reconcileItem(checkpoint, { provider: source, path: parsePosix("/a.txt") }, { provider: to, path: parsePosix("/out.txt") },
      item, plan, { signal: signal(), chunkBytes: 1024, call: (call) => call() }, async () => {});
    return { run, rename };
  }
  it("min precision, 30 s apart → unknown, nothing is renamed", async () => {
    const s = await restart("min", 1230, 1200);
    await expect(s.run()).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(s.rename).not.toHaveBeenCalled();
  });
  it("min precision, 90 s apart → republished", async () => {
    const s = await restart("min", 1290, 1200);
    await expect(s.run()).resolves.toBe("done");
    expect(s.rename).toHaveBeenCalledTimes(1);
  });
});

// --- review 1: a move never removes the source on the strength of size and mtime alone ---

test("move without rename, precision unknown: the target is replaced behind the runner's back (same size and mtime) → the source is kept", async () => {
  const provider = new FakeProvider("host:x");
  provider.precision = "unknown";
  provider.dropCapability("rename");
  await provider.mkdir(parsePosix("/d"), signal());
  provider.put(parsePosix("/a.txt"), bytes("abc"), "1000");
  const deps: PlannerDeps = {
    provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-00000000002a",
    limits: { maxItems: 10, maxDepth: 4 }, protectedPathsFor: () => [],
  };
  const plan = await buildPlan({
    kind: "move", initiator: { kind: "owner" }, sources: [{ endpoint: "host:x", path: parsePosix("/a.txt") }],
    targetDir: { endpoint: "host:x", path: parsePosix("/d") }, newName: null, conflictPolicy: "ask", verify: "size",
  }, deps, signal());
  const store = new MemoryJobStore();
  const original = store.checkpoint.bind(store);
  vi.spyOn(store, "checkpoint").mockImplementation(async (checkpoint) => {
    await original(checkpoint);
    if (checkpoint.phase === "verified" && checkpoint.committed) {
      // Another writer puts other bytes of the same size at the same mtime.
      provider.put(parsePosix("/d/a.txt"), bytes("XYZ"), checkpoint.committed.mtimeNs ?? "1");
    }
  });
  const runner = new JobRunner({
    store, provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-0000000000ee",
    chunkBytes: 1024, retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  const { id } = await runner.submit(plan);
  const job: OperationJob = await vi.waitFor(async () => {
    const found = (await store.get(id))!;
    expect(["completed", "failed", "unknown"]).toContain(found.state);
    return found;
  });
  expect(provider.contents(parsePosix("/a.txt"))).toEqual(new Uint8Array([97, 98, 99]));
  expect(provider.contents(parsePosix("/d/a.txt"))).toEqual(new Uint8Array([88, 89, 90]));
  expect(job.items[0]?.outcome).not.toBe("done");
});
