// Task 3c on the reference provider: a move removes its source directory after the copy. A file someone puts into that
// directory right before its removal must stop the removal at the directory as a conflict, and stay.
import { expect, test, vi } from "vitest";
import { JobRunner } from "./job-runner.ts";
import type { OperationJob } from "./model.ts";
import { buildPlan, type PlannerDeps } from "./planner.ts";
import { parsePosix } from "./path.ts";
import { FakeProvider } from "./testing/fake-provider.ts";
import { MemoryJobStore } from "./testing/memory-job-store.ts";

const NOW = new Date("2026-11-29T00:00:00.000Z");
const bytes = (text: string) => new TextEncoder().encode(text);
const signal = () => new AbortController().signal;

test("a file put into the moved directory right before its removal stops the removal there as a conflict; the file stays", async () => {
  const provider = new FakeProvider("host:x");
  provider.dropCapability("rename"); // a directory move copies its children, then removes the source directory
  for (const dir of ["/d", "/d/e", "/out"]) await provider.mkdir(parsePosix(dir), signal());
  provider.put(parsePosix("/d/e/f.txt"), bytes("abc"), "1000");
  const deps: PlannerDeps = {
    provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-0000000003c1",
    limits: { maxItems: 10, maxDepth: 4 }, protectedPathsFor: () => [],
  };
  const plan = await buildPlan({
    kind: "move", initiator: { kind: "owner" }, sources: [{ endpoint: "host:x", path: parsePosix("/d") }],
    targetDir: { endpoint: "host:x", path: parsePosix("/out") }, newName: null, conflictPolicy: "ask", verify: "size",
  }, deps, signal());
  let foreign = false;
  provider.delay = async (op, path) => {
    if (op === "remove" && !foreign && path.segments.length === 1) {
      foreign = true;
      provider.put(parsePosix("/d/x.txt"), bytes("foreign"), "2000");
    }
  };
  const store = new MemoryJobStore();
  let changed = Promise.withResolvers<void>();
  const runner = new JobRunner({
    store, provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-0000000003c2",
    chunkBytes: 1024, retryDelay: vi.fn(async () => {}),
    onEvent: () => { changed.resolve(); changed = Promise.withResolvers<void>(); },
  });
  const { id } = await runner.submit(plan);
  let job: OperationJob;
  for (;;) {
    const next = changed.promise;
    job = (await store.get(id))!;
    if (["completed", "failed", "unknown", "awaiting_decision"].includes(job.state)) break;
    await next;
  }
  expect(foreign).toBe(true);
  expect({ state: job.state, reason: job.pendingConflict?.reason }).toEqual({ state: "awaiting_decision", reason: "source_changed" });
  expect(provider.contents(parsePosix("/out/d/e/f.txt"))).toEqual(bytes("abc"));
  expect(provider.contents(parsePosix("/d/x.txt"))).toEqual(bytes("foreign"));
});
