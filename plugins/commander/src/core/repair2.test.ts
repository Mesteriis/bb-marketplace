import { describe, expect, it, vi } from "vitest";
import { CommanderError } from "./errors.ts";
import { JobRunner } from "./job-runner.ts";
import type { Checkpoint } from "./job-store.ts";
import { planDigest, type OperationJob, type OperationPlan } from "./model.ts";
import { parsePosix } from "./path.ts";
import { FakeProvider } from "./testing/fake-provider.ts";
import { MemoryJobStore } from "./testing/memory-job-store.ts";

const SHA_ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const NOW = new Date("2026-11-28T00:00:00.000Z");
const date = NOW.toISOString();
const bytes = (text: string) => new TextEncoder().encode(text);
const JOB = "323e4567-e89b-42d3-a456-426614174011";
const targetPath = parsePosix("/d/a.txt");

async function plan(kind: "copy" | "move", fromEndpoint: string, toEndpoint: string): Promise<OperationPlan> {
  const unsigned: Omit<OperationPlan, "digest"> = {
    id: "123e4567-e89b-42d3-a456-426614174099", createdAt: date, initiator: { kind: "owner" }, kind,
    sourceEndpoint: fromEndpoint as never, targetEndpoint: toEndpoint as never,
    targetDir: { endpoint: toEndpoint as never, path: parsePosix("/d") },
    items: [{
      source: { endpoint: fromEndpoint as never, path: parsePosix("/a.txt") }, target: { endpoint: toEndpoint as never, path: targetPath },
      kind: "file", fingerprint: { size: "3", mtimeNs: "1000" }, expectTarget: "absent",
    }],
    route: fromEndpoint === toEndpoint ? "same-endpoint" : "relay-server", conflictPolicy: "ask", verify: "size", totalBytes: "3",
  };
  return { ...unsigned, digest: await planDigest(unsigned) };
}

async function recover(opts: {
  kind: "copy" | "move"; sourceFails: "none" | "get" | "stat"; intent: NonNullable<Checkpoint["commitIntent"]>; target: string | null;
  tamperAfterProof?: boolean; targetStatFailsAfterProof?: boolean;
}) {
  const from = new FakeProvider("host:from");
  const to = new FakeProvider("host:to");
  to.enableDirectWrites();
  to.openUploads.add("up-1");
  await to.mkdir(parsePosix("/d"), new AbortController().signal);
  from.put(parsePosix("/a.txt"), bytes("abc"), "1000");
  if (opts.target !== null) to.put(targetPath, bytes(opts.target), "2000");
  if (opts.sourceFails === "stat") from.stat = async () => { throw new CommanderError("connection_failed", "source offline"); };
  const p = await plan(opts.kind, "host:from", "host:to");
  const store = new MemoryJobStore();
  const job: OperationJob = {
    id: JOB, plan: p, state: "interrupted", awaitsOwner: false, currentItem: 0, pendingConflict: null, error: null,
    progress: { itemsDone: 0, itemsTotal: 1, bytesDone: "0", bytesTotal: "3" }, items: [{ outcome: "pending", error: null }],
    createdAt: date, updatedAt: date,
  };
  await store.create(job);
  await store.checkpoint({
    jobId: JOB, itemIndex: 0, phase: "copying", bytesDone: "3", tempPath: null, targetPath, expectTarget: "absent", verified: null,
    commitIntent: opts.intent,
  });
  const abort = vi.spyOn(to, "abortDirect");
  if (opts.tamperAfterProof) {
    const original = store.checkpoint.bind(store);
    vi.spyOn(store, "checkpoint").mockImplementation(async (checkpoint) => {
      await original(checkpoint);
      // The target is replaced right after the publication was proven, before the move confirms it again.
      if (checkpoint.phase === "verified" && checkpoint.committed && to.contents(targetPath)?.[0] === 97) {
        to.put(targetPath, bytes("XYZ"), "2000");
      }
    });
  }
  if (opts.targetStatFailsAfterProof) {
    const original = store.checkpoint.bind(store);
    vi.spyOn(store, "checkpoint").mockImplementation(async (checkpoint) => {
      await original(checkpoint);
      if (checkpoint.phase === "verified" && checkpoint.committed) {
        const stat = to.stat.bind(to);
        let failed = false;
        to.stat = async (path, signal) => {
          if (!failed && path.segments.length === 2) { failed = true; throw new CommanderError("connection_failed", "target offline"); }
          return stat(path, signal);
        };
      }
    });
  }
  const runner = new JobRunner({
    store, now: () => NOW, uuid: () => "00000000-0000-4000-8000-0000000000b1", chunkBytes: 1024, retryDelay: vi.fn(async () => {}), onEvent: () => {},
    provider: (id) => {
      if (id === "host:from") {
        if (opts.sourceFails === "get") throw new CommanderError("connection_failed", "source endpoint unavailable");
        return from;
      }
      return to;
    },
  });
  await runner.recover();
  const done = await vi.waitFor(async () => {
    const found = (await store.get(JOB))!;
    expect(["completed", "failed", "unknown", "interrupted"]).toContain(found.state);
    return found;
  });
  return { done, abort, to, from, store };
}
const full = { kind: "direct", target: targetPath, uploadId: "up-1", size: "3", sha256: SHA_ABC } as const;

describe("direct recovery touches neither the source nor its provider before the target is judged (review 1)", () => {
  for (const sourceFails of ["get", "stat"] as const) {
    it(`the source ${sourceFails} fails: the SHA-256 of the target proves the copy and the upload is aborted`, async () => {
      const { done, abort, to } = await recover({ kind: "copy", sourceFails, intent: full, target: "abc" });
      expect(done.state).toBe("completed");
      expect(done.items[0]).toMatchObject({ outcome: "done" });
      expect(abort).toHaveBeenCalledWith(targetPath, "up-1", expect.anything(), tempNameFor(JOB, 0), expect.objectContaining({ completeIntent: true }));
      expect([...to.openUploads]).toEqual([]);
    });
  }
  it("a move with an unreachable source: the copy is proven, the source is not touched and stays (noted)", async () => {
    const { done, from } = await recover({ kind: "move", sourceFails: "get", intent: full, target: "abc" });
    expect(done.state).toBe("completed");
    expect(done.items[0]).toEqual({ outcome: "done", error: "Source changed; source retained" });
    expect(from.contents(parsePosix("/a.txt"))).toEqual(new Uint8Array([97, 98, 99]));
  });
});

describe("restart of a move with a direct publication keeps the checkpoint it saved (review 3)", () => {
  it("committed survives, and the removed commitIntent does not come back", async () => {
    const { done, store, from } = await recover({ kind: "move", sourceFails: "none", intent: full, target: "abc" });
    expect(done.state).toBe("completed");
    expect(from.contents(parsePosix("/a.txt"))).toBeNull();
    const last = (await store.lastCheckpoint(JOB, 0))!;
    expect(last.committed).toEqual({ size: "3", mtimeNs: "2000", sha256: SHA_ABC });
    expect(last.commitIntent).toBeUndefined();
    expect(last.verified).toEqual({ size: "3", sha256: SHA_ABC });
    expect(last.phase).toBe("source_removed");
  });
});

// --- review 4: "is this .part ours" honours versions and the one proof rule ---

import { reconcileItem, tempNameFor } from "./reconcile.ts";
import type { PlanItem } from "./model.ts";

function tempRecovery(opts: {
  stagedVersion?: string; recordedVersion?: string; writing?: boolean; stagedMtime?: string; recordedMtime?: string;
  precision?: "ns" | "unknown";
}) {
  const from = new FakeProvider("host:from");
  const to = new FakeProvider("host:to");
  to.precision = opts.precision ?? "ns";
  from.put(parsePosix("/a.txt"), bytes("abc"), "1000");
  const tempPath = parsePosix("/d/" + (tempNameFor(JOB, 0) as { t: string }).t);
  to.put(tempPath, bytes("abc"), opts.stagedMtime ?? "100", opts.stagedVersion);
  const item: PlanItem = {
    source: { endpoint: "host:from", path: parsePosix("/a.txt") }, target: { endpoint: "host:to", path: targetPath },
    kind: "file", fingerprint: { size: "3", mtimeNs: "1000" }, expectTarget: "absent",
  };
  const checkpoint: Checkpoint = {
    jobId: JOB, itemIndex: 0, phase: "copying", bytesDone: "3", tempPath, targetPath, expectTarget: "absent", verified: null,
    tempFingerprint: { size: "3", mtimeNs: opts.recordedMtime ?? "100", ...(opts.recordedVersion === undefined ? {} : { version: opts.recordedVersion }) },
    ...(opts.writing ? { writing: { offset: "0", length: 3 } } : {}),
  };
  const removed = vi.spyOn(to, "remove");
  const run = () => reconcileItem(checkpoint, { provider: from, path: parsePosix("/a.txt") }, { provider: to, path: targetPath }, item,
    { kind: "copy", conflictPolicy: "ask", verify: "size" } as unknown as OperationPlan,
    { signal: new AbortController().signal, chunkBytes: 1024, call: (call) => call() }, async () => {});
  return { run, removed, to, tempPath };
}

describe("recovering a temp file removes it only when it is provably ours", () => {
  it("a contradicting version (the file carries another ETag than the one recorded, no write in flight) is not ours: unknown, not removed", async () => {
    const s = tempRecovery({ recordedVersion: "\"w1\"", stagedVersion: "\"w2\"" });
    await expect(s.run()).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(s.removed).not.toHaveBeenCalled();
    expect(s.to.contents(s.tempPath)).toEqual(new Uint8Array([97, 98, 99]));
  });
  it("a recorded version that is gone from the file is not ours either", async () => {
    const s = tempRecovery({ recordedVersion: "\"w1\"" });
    await expect(s.run()).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(s.removed).not.toHaveBeenCalled();
  });
  it("the same version is ours: the temp is removed and the item starts again", async () => {
    const s = tempRecovery({ recordedVersion: "\"w1\"", stagedVersion: "\"w1\"" });
    await expect(s.run()).resolves.toBe("pending");
    expect(s.removed).toHaveBeenCalledTimes(1);
  });
  it("a write was in flight and the file carries another ETag than the recorded one: still not ours, 0 remove", async () => {
    const s = tempRecovery({ recordedVersion: "\"v1\"", stagedVersion: "\"v2\"", writing: true });
    await expect(s.run()).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(s.removed).not.toHaveBeenCalled();
    expect(s.to.contents(s.tempPath)).toEqual(new Uint8Array([97, 98, 99]));
  });
  it("a write was in flight and the version is the recorded one: ours, removed", async () => {
    const s = tempRecovery({ recordedVersion: "\"v1\"", stagedVersion: "\"v1\"", writing: true });
    await expect(s.run()).resolves.toBe("pending");
    expect(s.removed).toHaveBeenCalledTimes(1);
  });
  it("without versions an older mtime than recorded is not ours (the one order rule)", async () => {
    const s = tempRecovery({ recordedMtime: "200", stagedMtime: "100" });
    await expect(s.run()).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(s.removed).not.toHaveBeenCalled();
  });
  it("without versions a doubtful time (precision unknown) proves nothing: not ours", async () => {
    const s = tempRecovery({ precision: "unknown" });
    await expect(s.run()).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(s.removed).not.toHaveBeenCalled();
  });
});

// --- review 6: with uploadId null only the upload that carries our own label is aborted ---

describe("abortDirect with uploadId null aborts only the caller's own uploads", () => {
  it("two uploads of one key, ours (by the label made at open) and a foreign parallel one: only ours is aborted", async () => {
    const to = new FakeProvider("host:to");
    to.enableDirectWrites(0);
    const own = tempNameFor(JOB, 0);
    const foreign = tempNameFor("423e4567-e89b-42d3-a456-426614174022", 3);
    const ours = await to.openWrite(targetPath, { tempName: own, size: "3" }, new AbortController().signal);
    const theirs = await to.openWrite(targetPath, { tempName: foreign, size: "3" }, new AbortController().signal);
    expect(ours.kind === "direct" && theirs.kind === "direct" ? [ours.uploadId, theirs.uploadId] : []).toEqual(["up-1", "up-2"]);
    await to.abortDirect(targetPath, null, new AbortController().signal, own);
    expect([...to.openUploads]).toEqual(["up-2"]);
  });
  it("a given uploadId is aborted by id (the label was recorded with it)", async () => {
    const to = new FakeProvider("host:to");
    to.enableDirectWrites(0);
    const own = tempNameFor(JOB, 0);
    await to.openWrite(targetPath, { tempName: own, size: "3" }, new AbortController().signal);
    await to.openWrite(targetPath, { tempName: tempNameFor("423e4567-e89b-42d3-a456-426614174022", 3), size: "3" }, new AbortController().signal);
    await to.abortDirect(targetPath, "up-1", new AbortController().signal, own);
    expect([...to.openUploads]).toEqual(["up-2"]);
  });
  it("recovery passes the item's own label, so a foreign upload of the same key survives the cleanup", async () => {
    const from = new FakeProvider("host:from");
    const to = new FakeProvider("host:to");
    to.enableDirectWrites(0);
    from.put(parsePosix("/a.txt"), bytes("abc"), "1000");
    await to.mkdir(parsePosix("/d"), new AbortController().signal);
    await to.openWrite(targetPath, { tempName: tempNameFor(JOB, 0), size: "3" }, new AbortController().signal);
    await to.openWrite(targetPath, { tempName: tempNameFor("423e4567-e89b-42d3-a456-426614174022", 3), size: "3" }, new AbortController().signal);
    const item: PlanItem = {
      source: { endpoint: "host:from", path: parsePosix("/a.txt") }, target: { endpoint: "host:to", path: targetPath },
      kind: "file", fingerprint: { size: "3", mtimeNs: "1000" }, expectTarget: "absent",
    };
    const checkpoint: Checkpoint = {
      jobId: JOB, itemIndex: 0, phase: "prepared", bytesDone: "0", tempPath: null, targetPath, expectTarget: "absent", verified: null,
      commitIntent: { kind: "direct", target: targetPath, uploadId: null },
    };
    await expect(reconcileItem(checkpoint, null, { provider: to, path: targetPath }, item,
      { kind: "copy", conflictPolicy: "ask", verify: "size" } as unknown as OperationPlan,
      { signal: new AbortController().signal, chunkBytes: 1024, call: (call) => call() }, async () => {})).resolves.toBe("pending");
    expect([...to.openUploads]).toEqual(["up-2"]);
  });
});

describe("a target replaced after the proven direct publication of a move (review 2)", () => {
  it("the re-check of the target fails: the item is unknown, not completed, and the source stays byte for byte", async () => {
    const { done, from, to } = await recover({ kind: "move", sourceFails: "none", intent: full, target: "abc", tamperAfterProof: true });
    expect(done.state).toBe("unknown");
    expect(done.items[0]?.outcome).toBe("unknown");
    expect(from.contents(parsePosix("/a.txt"))).toEqual(new Uint8Array([97, 98, 99]));
    expect(to.contents(targetPath)).toEqual(new Uint8Array([88, 89, 90]));
  });
});

describe("a manual retry judges a direct write by the target first, like a restart (review 3)", () => {
  it("the provider of the source cannot be obtained: the SHA-256 of the target proves the copy, the upload is aborted, the item is done", async () => {
    const from = new FakeProvider("host:from");
    const to = new FakeProvider("host:to");
    to.enableDirectWrites();
    to.openUploads.add("up-1");
    await to.mkdir(parsePosix("/d"), new AbortController().signal);
    to.put(targetPath, bytes("abc"), "2000");
    from.put(parsePosix("/a.txt"), bytes("abc"), "1000");
    const store = new MemoryJobStore();
    await store.create({
      id: JOB, plan: await plan("copy", "host:from", "host:to"), state: "unknown", awaitsOwner: false, currentItem: null, pendingConflict: null,
      error: { code: "outcome_unknown", message: "lost", retryable: false },
      progress: { itemsDone: 1, itemsTotal: 1, bytesDone: "0", bytesTotal: "3" }, items: [{ outcome: "unknown", error: "lost", code: undefined }],
      createdAt: date, updatedAt: date,
    } as OperationJob);
    await store.checkpoint({
      jobId: JOB, itemIndex: 0, phase: "copying", bytesDone: "3", tempPath: null, targetPath, expectTarget: "absent", verified: null, commitIntent: full,
    });
    const abort = vi.spyOn(to, "abortDirect");
    const runner = new JobRunner({
      store, now: () => NOW, uuid: () => "00000000-0000-4000-8000-0000000000b2", chunkBytes: 1024, retryDelay: vi.fn(async () => {}), onEvent: () => {},
      provider: (id) => {
        if (id === "host:from") throw new CommanderError("connection_failed", "source endpoint unavailable");
        return to;
      },
    });
    const result = await runner.retryJob(JOB, { kind: "owner" });
    expect(result.plan).toBeNull();
    expect((await store.get(JOB))!.items[0]).toMatchObject({ outcome: "done" });
    expect(abort).toHaveBeenCalledWith(targetPath, "up-1", expect.anything(), tempNameFor(JOB, 0), expect.objectContaining({ completeIntent: true }));
    expect([...to.openUploads]).toEqual([]);
  });
});

describe("a target that cannot be re-confirmed is never a mere note (review 5, 1)", () => {
  it("the second stat of the target fails with connection_failed: the item is unknown and the source stays", async () => {
    const { done, from } = await recover({ kind: "move", sourceFails: "none", intent: full, target: "abc", targetStatFailsAfterProof: true });
    expect(done.state).toBe("unknown");
    expect(done.items[0]?.outcome).toBe("unknown");
    expect(from.contents(parsePosix("/a.txt"))).toEqual(new Uint8Array([97, 98, 99]));
  });
});

// --- review 5, 2 and 3: a size is not a proof when the time is doubtful ---

import { confirmVerified } from "./reconcile.ts";

function verifiedProbe(precision: "ns" | "unknown", checkpoint: Partial<Checkpoint> & Pick<Checkpoint, "verified">, targetBytes = "XYZ") {
  const to = new FakeProvider("host:to");
  to.precision = precision;
  to.put(targetPath, bytes(targetBytes), "2000");
  const full: Checkpoint = { jobId: JOB, itemIndex: 0, phase: "verified", bytesDone: "3", tempPath: null, targetPath, expectTarget: "absent", ...checkpoint };
  return confirmVerified({ provider: to, path: targetPath }, full, "file", { signal: new AbortController().signal, chunkBytes: 1024, call: (c) => c() });
}

describe("confirmVerified without a recorded SHA-256 or committed version", () => {
  it("a checkpoint with only verified.size at precision unknown does not confirm other bytes of the same size", async () => {
    await expect(verifiedProbe("unknown", { verified: { size: "3" } })).resolves.toBe(false);
  });
  it("a precise time proves nothing without a recorded time: a size alone does not confirm the target either", async () => {
    await expect(verifiedProbe("ns", { verified: { size: "3" } })).resolves.toBe(false);
  });
  it("a recorded SHA-256 confirms the target at precision unknown, and another one refuses it", async () => {
    await expect(verifiedProbe("unknown", { verified: { size: "3", sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" } }, "abc")).resolves.toBe(true);
    await expect(verifiedProbe("unknown", { verified: { size: "3", sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" } })).resolves.toBe(false);
  });
  it("a committed fingerprint with a version confirms it at precision unknown when the version is the same", async () => {
    const to = new FakeProvider("host:to");
    to.precision = "unknown";
    to.put(targetPath, bytes("XYZ"), "2000", "\"v1\"");
    const checkpoint: Checkpoint = {
      jobId: JOB, itemIndex: 0, phase: "verified", bytesDone: "3", tempPath: null, targetPath, expectTarget: "absent",
      verified: { size: "3" }, committed: { size: "3", mtimeNs: "2000", version: "\"v1\"" },
    };
    const ctx = { signal: new AbortController().signal, chunkBytes: 1024, call: <T,>(c: () => Promise<T>) => c() };
    await expect(confirmVerified({ provider: to, path: targetPath }, checkpoint, "file", ctx)).resolves.toBe(true);
    to.put(targetPath, bytes("XYZ"), "2000", "\"v2\"");
    await expect(confirmVerified({ provider: to, path: targetPath }, checkpoint, "file", ctx)).resolves.toBe(false);
  });
});

describe("a move in phase committed whose source has vanished confirms the destination by proof, not by size and time (review 5, 3)", () => {
  function committedMove(precision: "ns" | "unknown", destination: string, sourceHash?: string) {
    const from = new FakeProvider("host:from");
    const to = new FakeProvider("host:to");
    to.precision = precision;
    to.put(targetPath, bytes(destination), "2000");
    const item: PlanItem = {
      source: { endpoint: "host:from", path: parsePosix("/a.txt") }, target: { endpoint: "host:to", path: targetPath },
      kind: "file", fingerprint: { size: "3", mtimeNs: "1000" }, expectTarget: "absent",
    };
    const checkpoint: Checkpoint = {
      jobId: JOB, itemIndex: 0, phase: "committed", bytesDone: "3", tempPath: null, targetPath, expectTarget: "absent", verified: null,
      committed: { size: "3", mtimeNs: "2000" }, ...(sourceHash ? { sourceHash } : {}),
    };
    const saved: Checkpoint[] = [];
    const run = () => reconcileItem(checkpoint, { provider: from, path: parsePosix("/a.txt") }, { provider: to, path: targetPath }, item,
      { kind: "move", conflictPolicy: "ask", verify: "size" } as unknown as OperationPlan,
      { signal: new AbortController().signal, chunkBytes: 1024, call: (c) => c() }, async (c) => { saved.push(c); });
    return { run, saved };
  }
  it("precision unknown, same size and time, other bytes, no hash → unknown", async () => {
    await expect(committedMove("unknown", "XYZ").run()).rejects.toMatchObject({ code: "outcome_unknown" });
  });
  it("a precise time is still a proof as before → done", async () => {
    const s = committedMove("ns", "abc");
    await expect(s.run()).resolves.toBe("done");
    expect(s.saved.at(-1)).toMatchObject({ phase: "verified", verified: { size: "3" } });
  });
  it("precision unknown but the transfer hash equals the destination's → done", async () => {
    const sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    await expect(committedMove("unknown", "abc", sha).run()).resolves.toBe("done");
    await expect(committedMove("unknown", "XYZ", sha).run()).rejects.toMatchObject({ code: "outcome_unknown" });
  });
});

describe("a move whose source is gone and whose checkpoint has only verified.size (end to end, review 5 repeat)", () => {
  function gone(destination: string, verified: { size: string; sha256?: string }, phase: "verified" | "source_removed" = "source_removed") {
    const from = new FakeProvider("host:from");
    const to = new FakeProvider("host:to");
    to.put(targetPath, bytes(destination), "2000");
    const item: PlanItem = {
      source: { endpoint: "host:from", path: parsePosix("/a.txt") }, target: { endpoint: "host:to", path: targetPath },
      kind: "file", fingerprint: { size: "3", mtimeNs: "1000" }, expectTarget: "absent",
    };
    const checkpoint: Checkpoint = {
      jobId: JOB, itemIndex: 0, phase, bytesDone: "3", tempPath: null, targetPath, expectTarget: "absent", verified,
    };
    return reconcileItem(checkpoint, { provider: from, path: parsePosix("/a.txt") }, { provider: to, path: targetPath }, item,
      { kind: "move", conflictPolicy: "ask", verify: "size" } as unknown as OperationPlan,
      { signal: new AbortController().signal, chunkBytes: 1024, call: (c) => c() }, async () => {});
  }
  it("precise time, verified.size = 3, the target was replaced by XYZ → outcome_unknown", async () => {
    await expect(gone("XYZ", { size: "3" })).rejects.toMatchObject({ code: "outcome_unknown" });
    await expect(gone("XYZ", { size: "3" }, "verified")).rejects.toMatchObject({ code: "outcome_unknown" });
  });
  it("even the intended bytes are not confirmed by a size alone → outcome_unknown", async () => {
    await expect(gone("abc", { size: "3" })).rejects.toMatchObject({ code: "outcome_unknown" });
  });
  it("the matching SHA-256 of the target confirms it → done; the SHA-256 of other bytes does not", async () => {
    const sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    await expect(gone("abc", { size: "3", sha256: sha })).resolves.toBe("done");
    await expect(gone("XYZ", { size: "3", sha256: sha })).rejects.toMatchObject({ code: "outcome_unknown" });
  });
});
