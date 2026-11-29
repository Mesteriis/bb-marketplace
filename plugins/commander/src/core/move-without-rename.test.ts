import { expect, test, vi } from "vitest";
import { JobRunner } from "./job-runner.ts";
import type { OperationJob } from "./model.ts";
import { buildPlan, type PlannerDeps } from "./planner.ts";
import { parsePosix } from "./path.ts";
import { FakeProvider } from "./testing/fake-provider.ts";
import { MemoryJobStore } from "./testing/memory-job-store.ts";

const NOW = new Date("2026-11-28T00:00:00.000Z");
const bytes = (text: string) => new TextEncoder().encode(text);
const signal = () => new AbortController().signal;
const from = parsePosix("/a.txt");
const to = parsePosix("/d/a.txt");

async function setup() {
  const provider = new FakeProvider("host:x");
  provider.dropCapability("rename");
  await provider.mkdir(parsePosix("/d"), signal());
  provider.put(from, bytes("abc"), "1000");
  const deps: PlannerDeps = {
    provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-000000000027",
    limits: { maxItems: 10, maxDepth: 4 }, protectedPathsFor: () => [],
  };
  const plan = await buildPlan({
    kind: "move", initiator: { kind: "owner" }, sources: [{ endpoint: "host:x", path: from }],
    targetDir: { endpoint: "host:x", path: parsePosix("/d") }, newName: null, conflictPolicy: "ask", verify: "size",
  }, deps, signal());
  const store = new MemoryJobStore();
  const runner = new JobRunner({
    store, provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-0000000000cc",
    chunkBytes: 1024, retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  const run = async (): Promise<OperationJob> => {
    const { id } = await runner.submit(plan);
    return vi.waitFor(async () => {
      const job = (await store.get(id))!;
      expect(["completed", "failed", "unknown", "awaiting_decision"]).toContain(job.state);
      return job;
    });
  };
  return { provider, plan, run, store };
}

test("move on a provider without rename copies, verifies and only then removes the source", async () => {
  const { provider, run } = await setup();
  const job = await run();
  expect(job.state).toBe("completed");
  expect(provider.contents(to)).toEqual(bytes("abc"));
  expect(provider.contents(from)).toBeNull();
  expect(provider.calls.some((c) => c.op === "rename")).toBe(false);
  const order = provider.calls.map((c) => c.op);
  expect(order.indexOf("commit")).toBeLessThan(order.lastIndexOf("remove"));
});

test("move without rename: target publish unconfirmed → source kept", async () => {
  const { provider, run } = await setup();
  let committed = false;
  provider.delay = async (op, path) => {
    if (op === "commit") committed = true;
    // The published target is replaced behind the runner's back before it can confirm it.
    if (committed && op === "stat" && path.segments.length === 2) {
      committed = false;
      provider.put(to, bytes("XYZ"), "1");
    }
  };
  const job = await run();
  expect(job.state).not.toBe("completed");
  expect(provider.contents(from)).toEqual(bytes("abc"));
  expect(provider.calls.some((c) => c.op === "remove" && c.path.segments.length === 1)).toBe(false);
});

// The 2a contract (job-runner.test.ts) for a source that changed after the copy: the copy stands, the item is done
// with the note below, the source is never removed. The report to the coordinator names this reading of "conflict".
test("move without rename: source changed after copy → source kept, item noted «Source changed; source retained»", async () => {
  const { provider, run } = await setup();
  let committed = false;
  provider.delay = async (op) => {
    if (op === "commit") committed = true;
    if (committed && op === "remove") {
      committed = false;
      provider.put(from, bytes("abcd"), "2000");
    }
  };
  const job = await run();
  // The source is intact byte for byte (the new "abcd"); the target is the copy as it was before the change ("abc").
  expect(provider.contents(from)).toEqual(new Uint8Array([97, 98, 99, 100]));
  expect(provider.contents(to)).toEqual(new Uint8Array([97, 98, 99]));
  expect(job.state).toBe("completed");
  expect(job.items[0]).toEqual({ outcome: "done", error: "Source changed; source retained" });
});
