import { createHash } from "node:crypto";
import { expect, test, vi } from "vitest";
import { CommanderError } from "./errors.ts";
import { JobRunner } from "./job-runner.ts";
import type { JobState, OperationPlan } from "./model.ts";
import { parsePosix } from "./path.ts";
import { PACK_STAGING_ENDPOINT, type PackPort, type StagedArchive } from "./pack-port.ts";
import { buildPlan } from "./planner.ts";
import { FakeProvider } from "./testing/fake-provider.ts";
import { MemoryJobStore } from "./testing/memory-job-store.ts";

const signal = new AbortController().signal;
const ABC_SHA = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

async function rig() {
  const from = new FakeProvider("host:from");
  const to = new FakeProvider("host:to");
  for (const dir of ["/in", "/in/d"]) await from.mkdir(parsePosix(dir), signal);
  await to.mkdir(parsePosix("/out"), signal);
  from.put(parsePosix("/in/a.txt"), new TextEncoder().encode("abc"), "1");
  from.put(parsePosix("/in/d/b.txt"), new TextEncoder().encode("de"), "2");
  const disposed: string[] = [];
  const requests: unknown[] = [];
  // The staged archive is the three bytes "abc": its SHA-256 is a known literal.
  const packer: PackPort = {
    async stage(request): Promise<StagedArchive> {
      requests.push(request);
      const staging = new FakeProvider(PACK_STAGING_ENDPOINT);
      staging.enableChecksum();
      const path = parsePosix("/" + request.jobId + "/archive");
      staging.put(path, new TextEncoder().encode("abc"), "7");
      return {
        provider: staging, path, fingerprint: { size: "3", mtimeNs: "7", sha256: ABC_SHA },
        dispose: async () => { disposed.push(request.jobId); },
      };
    },
  };
  let n = 0;
  const uuid = () => "523e4567-e89b-42d3-a456-" + String(++n).padStart(12, "0");
  const provider = (id: string) => (id === "host:from" ? from : to);
  const deps = { provider, now: () => new Date("2026-11-28T00:00:00.000Z"), uuid, limits: { maxItems: 1000, maxDepth: 16 }, protectedPathsFor: () => [] };
  const store = new MemoryJobStore();
  const checkpoints = vi.spyOn(store, "checkpoint");
  const runner = new JobRunner({ store, provider, now: deps.now, uuid, chunkBytes: 1024 * 1024, retryDelay: async () => {}, onEvent: () => {}, packer });
  const plan = (conflictPolicy: "ask" | "overwrite" = "ask"): Promise<OperationPlan> => buildPlan({
    kind: "pack", initiator: { kind: "owner" },
    sources: [{ endpoint: "host:from", path: parsePosix("/in/a.txt") }, { endpoint: "host:from", path: parsePosix("/in/d") }],
    targetDir: { endpoint: "host:to", path: parsePosix("/out") }, newName: { t: "x.zip" }, conflictPolicy, verify: "size",
  }, deps, signal);
  const at = (id: string, state: JobState) => vi.waitFor(async () => {
    const job = (await store.get(id))!;
    expect(job.state).toBe(state);
    return job;
  }, { timeout: 5000 });
  return { from, to, runner, plan, at, checkpoints, disposed, requests, store, packer };
}

test("a pack job publishes the staged archive with commitIntent and marks every entry done", async () => {
  const { runner, plan, at, to, checkpoints, disposed, requests } = await rig();
  const { id } = await runner.submit(await plan());
  const job = await at(id, "completed");
  expect(to.contents(parsePosix("/out/x.zip"))).toEqual(new TextEncoder().encode("abc"));
  expect(job.items.map((item) => item.outcome)).toEqual(["done", "done", "done"]);
  expect(job.progress).toMatchObject({ itemsDone: 3, itemsTotal: 3, bytesDone: "5", bytesTotal: "5" });
  const intent = checkpoints.mock.calls.map(([c]) => c.commitIntent).filter(Boolean);
  expect(intent).toHaveLength(1);
  expect(intent[0]).toMatchObject({ size: "3", sha256: ABC_SHA });
  expect(requests).toEqual([{
    jobId: id, format: "zip", entries: [
      { name: "a.txt", kind: "file", source: { endpoint: "host:from", path: parsePosix("/in/a.txt") }, fingerprint: { size: "3", mtimeNs: "1" } },
      { name: "d", kind: "dir", source: { endpoint: "host:from", path: parsePosix("/in/d") }, fingerprint: expect.anything() },
      { name: "d/b.txt", kind: "file", source: { endpoint: "host:from", path: parsePosix("/in/d/b.txt") }, fingerprint: { size: "2", mtimeNs: "2" } },
    ],
  }]);
  expect(disposed).toEqual([id]);
  expect(to.temporaryCount).toBe(0);
});

test("a pack target that appeared between plan and run is a target_changed conflict and nothing is replaced", async () => {
  const { runner, plan, at, to, disposed, store } = await rig();
  const planned = await plan();
  to.put(parsePosix("/out/x.zip"), new TextEncoder().encode("OLD"), "9");
  const { id } = await runner.submit(planned);
  const job = await at(id, "awaiting_decision");
  expect(job.pendingConflict).toMatchObject({ reason: "target_changed", itemIndex: 0 });
  expect(to.contents(parsePosix("/out/x.zip"))).toEqual(new TextEncoder().encode("OLD"));
  expect(to.temporaryCount).toBe(0);
  expect(disposed).toEqual([id]);
  // The owner overwrites: the archive is built anew and replaces the file.
  await runner.decide(id, { conflictId: job.pendingConflict!.id, action: "overwrite", applyTo: "this" });
  await at(id, "completed");
  expect(to.contents(parsePosix("/out/x.zip"))).toEqual(new TextEncoder().encode("abc"));
  expect((await store.get(id))!.items.map((item) => item.outcome)).toEqual(["done", "done", "done"]);
  expect(disposed).toEqual([id, id]);
});

test("a source that no longer matches the plan is a source_changed conflict and no archive is published", async () => {
  const { runner, plan, at, to, packer } = await rig();
  packer.stage = async () => { throw new CommanderError("changed_since_plan", "A source changed"); };
  const { id } = await runner.submit(await plan());
  const job = await at(id, "awaiting_decision");
  expect(job.pendingConflict).toMatchObject({ reason: "source_changed", itemIndex: 0 });
  expect(to.contents(parsePosix("/out/x.zip"))).toBeNull();
});

test("a pack job without a packer fails as unsupported and every entry is failed", async () => {
  const { plan, store } = await rig();
  let n = 100;
  const provider = (id: string) => new FakeProvider(id);
  const runner = new JobRunner({ store, provider, now: () => new Date("2026-11-28T00:00:00.000Z"), uuid: () => "623e4567-e89b-42d3-a456-" + String(++n).padStart(12, "0"), onEvent: () => {} });
  const { id } = await runner.submit(await plan());
  const job = await vi.waitFor(async () => {
    const current = (await store.get(id))!;
    expect(current.state).toBe("failed");
    return current;
  });
  expect(job.error).toMatchObject({ code: "unsupported", reason: "archives_unavailable" });
  expect(job.items.every((item) => item.outcome === "failed")).toBe(true);
});

test("the SHA-256 of an empty and a 1 MiB zero file match the known values (fixture check)", () => {
  expect(createHash("sha256").update("").digest("hex")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  expect(createHash("sha256").update(new Uint8Array(1024 * 1024)).digest("hex")).toBe("30e14955ebf1352266dc2ff8067e68104607e750abb9d3b36582b8af909fcb58");
});
