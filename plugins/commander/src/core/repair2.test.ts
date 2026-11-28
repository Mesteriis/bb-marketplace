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
      expect(abort).toHaveBeenCalledWith(targetPath, "up-1", expect.anything());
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
