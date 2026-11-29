import { expect, test, vi } from "vitest";
import { compareFiles } from "./compare.ts";
import { JobRunner } from "./job-runner.ts";
import { buildPlan, type PlannerDeps } from "./planner.ts";
import { parsePosix } from "./path.ts";
import { observe } from "./reconcile.ts";
import { FakeProvider } from "./testing/fake-provider.ts";
import { MemoryJobStore } from "./testing/memory-job-store.ts";

const NOW = new Date("2026-11-28T00:00:00.000Z");
const bytes = (text: string) => new TextEncoder().encode(text);
const signal = () => new AbortController().signal;
const file = parsePosix("/a.bin");

// The version (ETag) must travel to the last check. Each test changes only the version: same size, same mtime, same bytes.

test("byte comparison passes the full fingerprint: a version that changes at equal size and mtime → changed_since_plan", async () => {
  const left = new FakeProvider("host:l");
  const right = new FakeProvider("host:r");
  left.put(file, bytes("abc"), "10", "\"v1\"");
  right.put(file, bytes("abc"), "20", "\"w1\"");
  let swapped = false;
  left.delay = async (op) => {
    if (op === "read" && !swapped) {
      swapped = true;
      left.put(file, bytes("abc"), "10", "\"v2\"");
    }
  };
  const reads = vi.spyOn(left, "read");
  await expect(compareFiles({ provider: left, path: file }, { provider: right, path: file }, "bytes", signal()))
    .rejects.toMatchObject({ code: "changed_since_plan" });
  // The provider itself is asked to check the version on every read, not only the final stat.
  expect(reads.mock.calls.map((call) => call[3])).toEqual([{ size: "3", mtimeNs: "10", version: "\"v1\"" }]);
});

test("the checksum barrier keeps the version: a version that changes during sha256 at equal size and mtime → changed_since_plan", async () => {
  const provider = new FakeProvider("host:x");
  provider.enableChecksum();
  provider.put(file, bytes("abc"), "10", "\"v1\"");
  provider.delay = async (op) => {
    if (op === "sha256") provider.put(file, bytes("abc"), "10", "\"v2\"");
  };
  await expect(observe({ provider, path: file }, { signal: signal(), chunkBytes: 1024, call: (c) => c() }, true))
    .rejects.toMatchObject({ code: "changed_since_plan" });
});

test("the checksum read path keeps the version too (provider without sha256)", async () => {
  const provider = new FakeProvider("host:x");
  provider.put(file, bytes("abc"), "10", "\"v1\"");
  let reads = 0;
  provider.delay = async (op) => {
    if (op === "read" && ++reads === 1) provider.put(file, bytes("abc"), "10", "\"v2\"");
  };
  await expect(observe({ provider, path: file }, { signal: signal(), chunkBytes: 1024, call: (c) => c() }, true))
    .rejects.toMatchObject({ code: "changed_since_plan" });
});

test("a copy through the read window sends the version: it changes while the source is read → the source changed, nothing is published", async () => {
  const provider = new FakeProvider("host:x");
  await provider.mkdir(parsePosix("/d"), signal());
  provider.put(file, bytes("abcdef"), "10", "\"v1\"");
  const deps: PlannerDeps = {
    provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-00000000002b",
    limits: { maxItems: 10, maxDepth: 4 }, protectedPathsFor: () => [],
  };
  const plan = await buildPlan({
    kind: "copy", initiator: { kind: "owner" }, sources: [{ endpoint: "host:x", path: file }],
    targetDir: { endpoint: "host:x", path: parsePosix("/d") }, newName: null, conflictPolicy: "ask", verify: "size",
  }, deps, signal());
  expect(plan.items[0]?.fingerprint?.version).toBe("\"v1\"");
  let reads = 0;
  provider.delay = async (op, path) => {
    if (op === "read" && path.segments.length === 1 && ++reads === 1) provider.put(file, bytes("abcdef"), "10", "\"v2\"");
  };
  const sourceReads = vi.spyOn(provider, "read").mock.calls;
  const store = new MemoryJobStore();
  const runner = new JobRunner({
    store, provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-0000000000ff",
    chunkBytes: 3, retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  const { id } = await runner.submit(plan);
  const job = await vi.waitFor(async () => {
    const found = (await store.get(id))!;
    expect(["completed", "failed", "unknown", "awaiting_decision"]).toContain(found.state);
    return found;
  });
  expect(job.state).toBe("awaiting_decision");
  expect(job.pendingConflict).toMatchObject({ reason: "source_changed" });
  expect(sourceReads.every((call) => call[3]?.version === "\"v1\"")).toBe(true);
  expect(sourceReads.length).toBeGreaterThan(0);
  expect(provider.contents(parsePosix("/d/a.bin"))).toBeNull();
  expect(provider.temporaryCount).toBe(0);
});
