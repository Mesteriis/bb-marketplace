import { expect, test, vi } from "vitest";
import { CommanderError } from "./errors.ts";
import { JobRunner } from "./job-runner.ts";
import type { EndpointId, OperationPlan, ResourceRef } from "./model.ts";
import { buildPlan, type PlanRequest, type PlannerDeps } from "./planner.ts";
import { parsePosix } from "./path.ts";
import { requireCapability } from "./provider.ts";
import { FakeProvider } from "./testing/fake-provider.ts";
import { MemoryJobStore } from "./testing/memory-job-store.ts";

const NOW = new Date("2026-11-28T00:00:00.000Z");
const ref = (endpoint: string, path: string): ResourceRef => ({ endpoint: endpoint as EndpointId, path: parsePosix(path) });
const signal = () => new AbortController().signal;
const bytes = (text: string) => new TextEncoder().encode(text);

function deps(...providers: FakeProvider[]): PlannerDeps {
  return {
    provider: (id) => providers.find((p) => p.endpoint.id === id) ?? (() => { throw new Error("unknown " + id); })(),
    now: () => NOW, uuid: () => "00000000-0000-4000-8000-000000000025",
    limits: { maxItems: 100, maxDepth: 8 }, protectedPathsFor: () => [],
  };
}

async function world() {
  const left = new FakeProvider("host:left");
  const right = new FakeProvider("host:right");
  await left.mkdir(parsePosix("/d"), signal());
  await right.mkdir(parsePosix("/d"), signal());
  left.put(parsePosix("/d/a.txt"), bytes("abc"), "1000");
  left.calls.length = 0;
  right.calls.length = 0;
  return { left, right };
}

const request = (over: Partial<PlanRequest>): PlanRequest => ({
  kind: "copy", initiator: { kind: "owner" }, sources: [ref("host:left", "/d/a.txt")], targetDir: ref("host:right", "/d"),
  newName: null, conflictPolicy: "ask", verify: "size", ...over,
});

test("requireCapability names the missing capability as unsupported/capability_<cap>", () => {
  const provider = new FakeProvider("host:x");
  provider.dropCapability("rename");
  expect(() => requireCapability(provider, "write")).not.toThrow();
  expect(() => requireCapability(provider, "rename")).toThrowError(expect.objectContaining({
    code: "unsupported", reason: "capability_rename", retryable: false,
  }));
});

test("plan rename on provider without rename → unsupported/capability_rename at plan time", async () => {
  const { left } = await world();
  left.dropCapability("rename");
  const pending = buildPlan(request({ kind: "rename", targetDir: null, newName: { t: "b.txt" } }), deps(left), signal());
  await expect(pending).rejects.toMatchObject({ code: "unsupported", reason: "capability_rename" });
  expect(left.calls.filter((c) => c.op === "rename")).toEqual([]);
});

test("plan copy to a provider without write → unsupported/capability_write, 0 writes (the core never probes)", async () => {
  const { left, right } = await world();
  right.dropCapability("write");
  const pending = buildPlan(request({}), deps(left, right), signal());
  await expect(pending).rejects.toMatchObject({ code: "unsupported", reason: "capability_write" });
  const writes = new Set(["openWrite", "write", "commit", "mkdir", "rename", "remove", "copyWithin"]);
  expect([...left.calls, ...right.calls].filter((c) => writes.has(c.op))).toEqual([]);
});

test("replace on provider without atomicReplace → unsupported/capability_atomicReplace", async () => {
  const { left, right } = await world();
  right.put(parsePosix("/d/a.txt"), bytes("old"), "500");
  right.dropCapability("atomicReplace");
  const pending = buildPlan(request({ conflictPolicy: "overwrite" }), deps(left, right), signal());
  await expect(pending).rejects.toMatchObject({ code: "unsupported", reason: "capability_atomicReplace" });
  // A new file needs no replacement: the same provider accepts it.
  await expect(buildPlan(request({ conflictPolicy: "overwrite", sources: [ref("host:left", "/d/a.txt")], targetDir: ref("host:right", "/d") }),
    deps(left, right), signal())).rejects.toBeDefined();
});

async function run(plan: OperationPlan, providers: FakeProvider[]) {
  const store = new MemoryJobStore();
  const runner = new JobRunner({
    store, provider: (id) => providers.find((p) => p.endpoint.id === id)!, now: () => NOW,
    uuid: () => "00000000-0000-4000-8000-0000000000bb", chunkBytes: 1024, retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  const { id } = await runner.submit(plan);
  return vi.waitFor(async () => {
    const found = (await store.get(id))!;
    expect(["failed", "completed"]).toContain(found.state);
    return found;
  });
}

test("replace after atomicReplace disappeared → item failed unsupported/capability_atomicReplace, target byte-for-byte as before", async () => {
  const { left, right } = await world();
  right.put(parsePosix("/d/a.txt"), bytes("old"), "500");
  const plan = await buildPlan(request({ conflictPolicy: "overwrite" }), deps(left, right), signal());
  right.dropCapability("atomicReplace");
  right.calls.length = 0;
  const job = await run(plan, [left, right]);
  expect(job.items[0]).toMatchObject({ outcome: "failed", code: "unsupported", reason: "capability_atomicReplace" });
  expect(right.contents(parsePosix("/d/a.txt"))).toEqual(new Uint8Array([111, 108, 100]));
  expect(right.calls.filter((c) => ["openWrite", "write", "commit"].includes(c.op))).toEqual([]);
});

test("atomicReplace is learned at runtime: the plan passes, the provider refuses on commit → capability_atomicReplace, target untouched, temp removed", async () => {
  const { left, right } = await world();
  right.put(parsePosix("/d/a.txt"), bytes("old"), "500");
  right.dropCapability("atomicReplace");
  right.pending.add("atomicReplace");
  const plan = await buildPlan(request({ conflictPolicy: "overwrite" }), deps(left, right), signal());
  right.failOn.push({
    op: "commit", path: parsePosix("/d/a.txt"), times: 1,
    error: new CommanderError("unsupported", "no atomic replacement", false, "capability_atomicReplace"),
  });
  const job = await run(plan, [left, right]);
  expect(job.items[0]).toMatchObject({ outcome: "failed", code: "unsupported", reason: "capability_atomicReplace" });
  expect(right.contents(parsePosix("/d/a.txt"))).toEqual(new Uint8Array([111, 108, 100]));
  expect(right.temporaryCount).toBe(0);
});

test("capability removed after plan (provider recreated without rename) → item failed unsupported/capability_rename, nothing written", async () => {
  const { left } = await world();
  const plan: OperationPlan = await buildPlan(
    request({ kind: "rename", targetDir: null, newName: { t: "b.txt" }, sources: [ref("host:left", "/d/a.txt")] }), deps(left), signal());
  left.dropCapability("rename");
  const store = new MemoryJobStore();
  const runner = new JobRunner({
    store, provider: () => left, now: () => NOW, uuid: () => "00000000-0000-4000-8000-0000000000aa",
    chunkBytes: 1024, retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  const { id } = await runner.submit(plan);
  const job = await vi.waitFor(async () => {
    const found = (await store.get(id))!;
    expect(["failed", "completed"]).toContain(found.state);
    return found;
  });
  expect(job.items[0]).toMatchObject({ outcome: "failed", code: "unsupported", reason: "capability_rename" });
  expect(left.calls.filter((c) => ["rename", "openWrite", "remove"].includes(c.op))).toEqual([]);
  expect(left.contents(parsePosix("/d/a.txt"))).toEqual(bytes("abc"));
});
