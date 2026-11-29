// Task 3c on the reference provider: a move removes its source directory after the copy. A file someone puts into that
// directory right before its removal must stop the removal at the directory as a conflict, and stay.
import { expect, test, vi } from "vitest";
import { CommanderError } from "./errors.ts";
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

/** Runs a delete of /d on the provider and returns the job once it stops or asks the owner. */
async function deleteD(provider: FakeProvider): Promise<OperationJob> {
  const deps: PlannerDeps = {
    provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-0000000003c3",
    limits: { maxItems: 10, maxDepth: 4 }, protectedPathsFor: () => [],
  };
  const plan = await buildPlan({
    kind: "delete", initiator: { kind: "owner" }, sources: [{ endpoint: "host:x", path: parsePosix("/d") }],
    targetDir: null, newName: null, conflictPolicy: "ask", verify: "size",
  }, deps, signal());
  provider.calls.length = 0; // only the run's calls count
  const store = new MemoryJobStore();
  let changed = Promise.withResolvers<void>();
  const runner = new JobRunner({
    store, provider: () => provider, now: () => NOW, uuid: () => "00000000-0000-4000-8000-0000000003c4",
    chunkBytes: 1024, retryDelay: vi.fn(async () => {}),
    onEvent: () => { changed.resolve(); changed = Promise.withResolvers<void>(); },
  });
  const { id } = await runner.submit(plan);
  for (;;) {
    const next = changed.promise;
    const job = (await store.get(id))!;
    if (["completed", "failed", "unknown", "awaiting_decision"].includes(job.state)) return job;
    await next;
  }
}

test("a not_empty refusal is a conflict even when the directory is empty again by the time the runner looks", async () => {
  const provider = new FakeProvider("host:x");
  await provider.mkdir(parsePosix("/d"), signal());
  const real = provider.remove.bind(provider);
  provider.remove = async (path, opts, s) => {
    if (opts.kind === "dir") throw new CommanderError("is_a_directory", "Directory is not empty", false, "not_empty");
    return real(path, opts, s);
  };
  const job = await deleteD(provider);
  expect({ state: job.state, reason: job.pendingConflict?.reason }).toEqual({ state: "awaiting_decision", reason: "source_changed" });
  expect(provider.calls.filter((call) => call.op === "list")).toHaveLength(0);
});

test.each([
  ["unsupported", "capability_remove"],
  ["permission_denied", undefined],
] as const)("a %s refusal of a non-empty directory stays that error, not a conflict", async (code, reason) => {
  const provider = new FakeProvider("host:x");
  await provider.mkdir(parsePosix("/d"), signal());
  const real = provider.remove.bind(provider);
  provider.remove = async (path, opts, s) => {
    if (opts.kind === "dir") {
      provider.put(parsePosix("/d/late.txt"), bytes("late"), "3000"); // non-empty when the runner would look
      throw new CommanderError(code, "Refused", false, reason);
    }
    return real(path, opts, s);
  };
  const job = await deleteD(provider);
  expect(job.pendingConflict).toBeNull();
  expect(job.items[0]!.code ?? job.error?.code).toBe(code);
});
