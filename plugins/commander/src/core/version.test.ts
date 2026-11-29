import { describe, expect, it, test } from "vitest";
import type { Checkpoint } from "./job-store.ts";
import type { Fingerprint, OperationPlan, PlanItem, TimePrecision } from "./model.ts";
import { buildPlan, type PlannerDeps } from "./planner.ts";
import { parsePosix } from "./path.ts";
import { matches, reconcileItem } from "./reconcile.ts";
import { FakeProvider } from "./testing/fake-provider.ts";

const signal = () => new AbortController().signal;
const bytes = (text: string) => new TextEncoder().encode(text);
const JOB = "223e4567-e89b-42d3-a456-426614174000";

describe("matches: stage-1 and 2a fingerprints without version compare as before", () => {
  const base: Fingerprint = { size: "3", mtimeNs: "5" };
  test("same size and mtime", () => expect(matches({ ...base }, base)).toBe(true));
  test("other mtime", () => expect(matches({ size: "3", mtimeNs: "6" }, base)).toBe(false));
  test("other size", () => expect(matches({ size: "4", mtimeNs: "5" }, base)).toBe(false));
  test("null against null", () => expect(matches({ size: "3", mtimeNs: null }, { size: "3", mtimeNs: null })).toBe(true));
  test("expected sha256 must be present and equal", () => {
    const sha = "a".repeat(64);
    expect(matches({ ...base, sha256: sha }, { ...base, sha256: sha })).toBe(true);
    expect(matches(base, { ...base, sha256: sha })).toBe(false);
  });
});

describe("matches with a version (ETag)", () => {
  it("equal versions are the same entry even when the time moved", () => {
    expect(matches({ size: "3", mtimeNs: "9", version: "\"e1\"" }, { size: "3", mtimeNs: "5", version: "\"e1\"" })).toBe(true);
  });
  it("different versions differ even at equal size and time", () => {
    expect(matches({ size: "3", mtimeNs: "5", version: "\"e2\"" }, { size: "3", mtimeNs: "5", version: "\"e1\"" })).toBe(false);
  });
  it("a version on one side only falls back to size and time", () => {
    expect(matches({ size: "3", mtimeNs: "5", version: "\"e1\"" }, { size: "3", mtimeNs: "5" })).toBe(true);
    expect(matches({ size: "3", mtimeNs: "5" }, { size: "3", mtimeNs: "6", version: "\"e1\"" })).toBe(false);
  });
});

test("the planner records the version of the source and of the target", async () => {
  const from = new FakeProvider("host:from");
  const to = new FakeProvider("host:to");
  await to.mkdir(parsePosix("/d"), signal());
  from.put(parsePosix("/a.txt"), bytes("abc"), "1000", "\"src-etag\"");
  to.put(parsePosix("/d/a.txt"), bytes("old"), "500", "\"dst-etag\"");
  const deps: PlannerDeps = {
    provider: (id) => (id === "host:from" ? from : to), now: () => new Date("2026-11-28T00:00:00Z"),
    uuid: () => "00000000-0000-4000-8000-000000000026", limits: { maxItems: 10, maxDepth: 4 }, protectedPathsFor: () => [],
  };
  const plan = await buildPlan({
    kind: "copy", initiator: { kind: "owner" }, sources: [{ endpoint: "host:from", path: parsePosix("/a.txt") }],
    targetDir: { endpoint: "host:to", path: parsePosix("/d") }, newName: null, conflictPolicy: "ask", verify: "size",
  }, deps, signal());
  expect(plan.items[0]?.fingerprint).toEqual({ size: "3", mtimeNs: "1000", version: "\"src-etag\"" });
  expect(plan.items[0]?.expectTarget).toEqual({ size: "3", mtimeNs: "500", version: "\"dst-etag\"" });
});

// --- restart: the target cannot be proven unchanged ---

function restart(over: { precision: TimePrecision; targetVersion?: string; expectVersion?: string }) {
  const from = new FakeProvider("host:from");
  const to = new FakeProvider("host:to");
  to.precision = over.precision;
  from.put(parsePosix("/a.txt"), bytes("abc"), "1000");
  // Same size and mtime as planned, but other bytes: someone wrote within the clock's resolution.
  to.put(parsePosix("/d/a.txt"), bytes("XYZ"), "500", over.targetVersion);
  const expectTarget: Fingerprint = { size: "3", mtimeNs: "500", ...(over.expectVersion === undefined ? {} : { version: over.expectVersion }) };
  const item: PlanItem = {
    source: { endpoint: "host:from", path: parsePosix("/a.txt") }, target: { endpoint: "host:to", path: parsePosix("/d/a.txt") },
    kind: "file", fingerprint: { size: "3", mtimeNs: "1000" }, expectTarget,
  };
  const plan = { kind: "move", conflictPolicy: "overwrite", verify: "size" } as unknown as OperationPlan;
  const checkpoint: Checkpoint = {
    jobId: JOB, itemIndex: 0, phase: "prepared", bytesDone: "0", tempPath: null,
    targetPath: parsePosix("/d/a.txt"), expectTarget, verified: null,
  };
  from.calls.length = 0;
  to.calls.length = 0;
  const run = () => reconcileItem(checkpoint, { provider: from, path: parsePosix("/a.txt") },
    { provider: to, path: parsePosix("/d/a.txt") }, item, plan,
    { signal: signal(), chunkBytes: 1024, call: (call) => call() }, async () => {});
  const mutations = () => [...from.calls, ...to.calls].filter((c) => ["openWrite", "write", "commit", "rename", "remove", "mkdir"].includes(c.op));
  return { run, mutations, from, to };
}

describe("restart with a target that has no version and precision unknown", () => {
  it("is unknown: no rewrite, no source removal (same size and time, other bytes)", async () => {
    const s = restart({ precision: "unknown" });
    await expect(s.run()).rejects.toMatchObject({ code: "outcome_unknown" });
    expect(s.mutations()).toEqual([]);
    expect(s.from.contents(parsePosix("/a.txt"))).toEqual(bytes("abc"));
    expect(s.to.contents(parsePosix("/d/a.txt"))).toEqual(bytes("XYZ"));
  });
  it("with a precise time the same state is still the planned one: the item may start again", async () => {
    const s = restart({ precision: "ns" });
    await expect(s.run()).resolves.toBe("pending");
  });
  it("equal versions prove the target even when its time precision is unknown", async () => {
    const s = restart({ precision: "unknown", targetVersion: "\"e1\"", expectVersion: "\"e1\"" });
    await expect(s.run()).resolves.toBe("pending");
  });
  it("different versions are unknown even with a precise time", async () => {
    const s = restart({ precision: "ns", targetVersion: "\"e2\"", expectVersion: "\"e1\"" });
    await expect(s.run()).rejects.toMatchObject({ code: "outcome_unknown" });
  });
});

describe("an expected version that has vanished is not proven (review 2)", () => {
  it("expected has a version, actual has none: same size and mtime are not enough", () => {
    expect(matches({ size: "3", mtimeNs: "5" }, { size: "3", mtimeNs: "5", version: "\"e1\"" })).toBe(false);
  });
  it("expected has a version, actual has another: not the same", () => {
    expect(matches({ size: "3", mtimeNs: "5", version: "\"e2\"" }, { size: "3", mtimeNs: "5", version: "\"e1\"" })).toBe(false);
  });
  it("expected has none: size and mtime still decide, whatever the actual carries", () => {
    expect(matches({ size: "3", mtimeNs: "5", version: "\"e1\"" }, { size: "3", mtimeNs: "5" })).toBe(true);
  });
  it("compareFiles refuses when the ETag it saw disappears during the comparison", async () => {
    const { compareFiles } = await import("./compare.ts");
    const left = new FakeProvider("host:l");
    const right = new FakeProvider("host:r");
    left.put(parsePosix("/a.bin"), bytes("abc"), "10", "\"v1\"");
    right.put(parsePosix("/a.bin"), bytes("abc"), "20");
    let swapped = false;
    left.delay = async (op) => {
      if (op === "read" && !swapped) { swapped = true; left.put(parsePosix("/a.bin"), bytes("abc"), "10"); }
    };
    await expect(compareFiles({ provider: left, path: parsePosix("/a.bin") }, { provider: right, path: parsePosix("/a.bin") }, "bytes", signal()))
      .rejects.toMatchObject({ code: "changed_since_plan" });
  });
  it("the planner's revalidation uses the same rule: a vanished ETag at equal size and mtime is a changed source", async () => {
    const { revalidate } = await import("./planner.ts");
    const from = new FakeProvider("host:from");
    const to = new FakeProvider("host:to");
    await to.mkdir(parsePosix("/d"), signal());
    from.put(parsePosix("/a.txt"), bytes("abc"), "1000", "\"src\"");
    const deps: PlannerDeps = {
      provider: (id) => (id === "host:from" ? from : to), now: () => new Date("2026-11-28T00:00:00Z"),
      uuid: () => "00000000-0000-4000-8000-000000000030", limits: { maxItems: 10, maxDepth: 4 }, protectedPathsFor: () => [],
    };
    const plan = await buildPlan({
      kind: "copy", initiator: { kind: "owner" }, sources: [{ endpoint: "host:from", path: parsePosix("/a.txt") }],
      targetDir: { endpoint: "host:to", path: parsePosix("/d") }, newName: null, conflictPolicy: "ask", verify: "size",
    }, deps, signal());
    from.put(parsePosix("/a.txt"), bytes("abc"), "1000");
    expect(await revalidate(plan, deps, signal())).toEqual({ ok: false, changed: [{ index: 0, reason: "source_changed" }] });
  });
});
