import { describe, expect, test } from "vitest";
import { compareDirs, orderVerdict, timeVerdict } from "./compare.ts";
import type { Entry, TimePrecision } from "./model.ts";
import { parsePosix } from "./path.ts";
import { buildSyncPlan, type SyncRequest } from "./sync.ts";
import { FakeProvider } from "./testing/fake-provider.ts";

const signal = new AbortController().signal;
const SEC = 1_000_000_000n;
const at = (seconds: number, precision: TimePrecision, extraNs = 0n) =>
  ({ mtimeNs: String(BigInt(seconds) * SEC + extraNs), mtimePrecision: precision });

describe("timeVerdict: a doubtful pair is unknown, never newer", () => {
  test.each<[string, Parameters<typeof timeVerdict>, string]>([
    ["null time on one side", [{ mtimeNs: null, mtimePrecision: "ns" }, at(10, "ns")], "unknown"],
    ["null time on the other side", [at(10, "ns"), { mtimeNs: null, mtimePrecision: "s" }], "unknown"],
    ["precision unknown on one side, equal numbers", [at(10, "unknown"), at(10, "ns")], "unknown"],
    ["precision unknown on the other side, far apart", [at(500, "ns"), at(10, "unknown")], "unknown"],
    ["ns vs ns, identical", [at(10, "ns"), at(10, "ns")], "equal"],
    ["ns vs ns, 1 ns apart", [at(10, "ns", 1n), at(10, "ns")], "newer"],
    ["ns vs ns, 1 ns older", [at(10, "ns"), at(10, "ns", 1n)], "older"],
    ["a copy with kept mtime: ns source 10.7 s, s target 10 s", [at(10, "ns", 700_000_000n), at(10, "s")], "equal"],
    ["s vs s, 0.5 s apart (inside the window, different seconds)", [at(11, "s", 200_000_000n), at(10, "s", 900_000_000n)], "unknown"],
    ["s vs s, exactly 1 s apart", [at(11, "s"), at(10, "s")], "newer"],
    ["min vs min, 30 s apart across a minute boundary", [at(190, "min"), at(160, "min")], "unknown"],
    ["min vs min, 30 s apart inside one minute: equal after rounding", [at(170, "min"), at(140, "min")], "equal"],
    ["min vs min, 90 s apart", [at(250, "min"), at(160, "min")], "newer"],
    ["min vs min, 90 s older", [at(160, "min"), at(250, "min")], "older"],
    ["ns source 5 s before a min target", [at(175, "ns"), at(180, "min")], "unknown"],
    ["ns source vs min target, same minute after rounding", [at(130, "ns"), at(120, "min")], "equal"],
    ["ms vs ms, 1 ms apart", [at(10, "ms", 1_000_000n), at(10, "ms")], "newer"],
  ])("%s → %s", (_name, [a, b], expected) => {
    expect(timeVerdict(a, b)).toBe(expected);
  });
});

describe("orderVerdict: for a pair already known to differ, rounding never means equal", () => {
  test("30 s apart inside one minute → unknown (rounded equal, but not the same time)", () => {
    expect(orderVerdict(at(170, "min"), at(140, "min"))).toBe("unknown");
  });
  test("exactly the same time → equal (a different content at one time stays a plain difference)", () => {
    expect(orderVerdict(at(10, "ns"), at(10, "ns"))).toBe("equal");
  });
  test("90 s apart at minute precision → newer", () => {
    expect(orderVerdict(at(250, "min"), at(160, "min"))).toBe("newer");
  });
});

function entry(name: string, size: string, time: Pick<Entry, "mtimeNs" | "mtimePrecision">): Entry {
  return { name: { t: name }, kind: "file", size, mode: null, linkTarget: null, hidden: false, ...time };
}

describe("compareDirs by size+mtime treats only proven equality as same", () => {
  const dirs = (left: Entry[], right: Entry[]) => compareDirs(
    { provider: new FakeProvider("host:l"), path: parsePosix("/") }, { provider: new FakeProvider("host:r"), path: parsePosix("/") },
    { by: "size+mtime", mtimeToleranceMs: 0, limit: 100 }, signal,
    { listings: [{ entries: left, partial: false }, { entries: right, partial: false }] },
  );
  test("same size, equal rounded time → same", async () => {
    expect((await dirs([entry("a", "3", at(10, "ns", 700_000_000n))], [entry("a", "3", at(10, "s"))])).same).toBe(1);
  });
  test("same size, equal numbers but precision unknown → differs, not same", async () => {
    const diff = await dirs([entry("a", "3", at(10, "ns"))], [entry("a", "3", at(10, "unknown"))]);
    expect([diff.same, diff.differ.length]).toEqual([0, 1]);
  });
  test("same size, null time → differs, not same", async () => {
    const diff = await dirs([entry("a", "3", { mtimeNs: null, mtimePrecision: "ns" })], [entry("a", "3", { mtimeNs: null, mtimePrecision: "ns" })]);
    expect([diff.same, diff.differ.length]).toEqual([0, 1]);
  });
});

describe("sync classifies a doubtful pair as unknown and never overwrites it", () => {
  function world(leftSeconds: number, rightSeconds: number, precision: TimePrecision) {
    const left = new FakeProvider("host:left");
    const right = new FakeProvider("host:right");
    left.precision = precision;
    right.precision = precision;
    left.put(parsePosix("/a.txt"), Uint8Array.of(1, 2), String(BigInt(leftSeconds) * SEC));
    right.put(parsePosix("/a.txt"), Uint8Array.of(9), String(BigInt(rightSeconds) * SEC));
    const req: SyncRequest = {
      left: { endpoint: "host:left", path: parsePosix("/") }, right: { endpoint: "host:right", path: parsePosix("/") },
      direction: "left-to-right", by: "size+mtime", includeDeletes: false,
    };
    const deps = {
      provider: (id: string) => (id === "host:left" ? left : right), now: () => new Date("2026-11-28T00:00:00Z"),
      uuid: () => crypto.randomUUID(), protectedPathsFor: () => [], limits: { maxItems: 100, maxDepth: 5 },
      initiator: { kind: "owner" } as const,
    };
    return { req, deps };
  }
  test('precision "min": files 30 s apart → unknown, not newer; 90 s apart → newer', async () => {
    const close = world(1230, 1200, "min");
    const doubtful = await buildSyncPlan(close.req, close.deps, signal);
    expect(doubtful.copies).toEqual([]);
    expect(doubtful.conflicts).toMatchObject([{ reason: "unknown" }]);
    const far = world(1290, 1200, "min");
    const clear = await buildSyncPlan(far.req, far.deps, signal);
    expect(clear.conflicts).toEqual([]);
    expect(clear.copies[0]?.items.map((item) => item.source?.path)).toEqual([parsePosix("/a.txt")]);
  });
  test("precision unknown on both sides → unknown, no copy", async () => {
    const w = world(2000, 1000, "unknown");
    const sync = await buildSyncPlan(w.req, w.deps, signal);
    expect(sync.copies).toEqual([]);
    expect(sync.conflicts).toMatchObject([{ reason: "unknown" }]);
  });
  test("a target 90 s newer at minute precision is target_newer, still no overwrite", async () => {
    const w = world(1200, 1290, "min");
    const sync = await buildSyncPlan(w.req, w.deps, signal);
    expect(sync.copies).toEqual([]);
    expect(sync.conflicts).toMatchObject([{ reason: "target_newer" }]);
  });
});

describe("sync re-checks the full fingerprint between the comparison and the plan (review 6)", () => {
  async function planAfterEtagChange(side: "source" | "target") {
    const left = new FakeProvider("host:left");
    const right = new FakeProvider("host:right");
    left.put(parsePosix("/a.txt"), Uint8Array.of(1, 2), String(2000n * SEC), "\"l1\"");
    right.put(parsePosix("/a.txt"), Uint8Array.of(9), String(1000n * SEC), "\"r1\"");
    const req: SyncRequest = {
      left: { endpoint: "host:left", path: parsePosix("/") }, right: { endpoint: "host:right", path: parsePosix("/") },
      direction: "left-to-right", by: "size+mtime", includeDeletes: false,
    };
    const deps = {
      provider: (id: string) => (id === "host:left" ? left : right), now: () => new Date("2026-11-28T00:00:00Z"),
      uuid: () => crypto.randomUUID(), protectedPathsFor: () => [], limits: { maxItems: 100, maxDepth: 5 },
      initiator: { kind: "owner" } as const,
    };
    // The comparison saw these versions; the entry then changed its version only (same size, same mtime).
    const compared = await compareDirs({ provider: left, path: parsePosix("/") }, { provider: right, path: parsePosix("/") },
      { by: "size+mtime", mtimeToleranceMs: 0, limit: 100 }, signal);
    if (side === "source") left.put(parsePosix("/a.txt"), Uint8Array.of(1, 2), String(2000n * SEC), "\"l2\"");
    else right.put(parsePosix("/a.txt"), Uint8Array.of(9), String(1000n * SEC), "\"r2\"");
    return buildSyncPlan(req, { ...deps, compared }, signal);
  }
  test("a target whose ETag changed at the same metadata → changed_since_plan", async () => {
    await expect(planAfterEtagChange("target")).rejects.toMatchObject({ code: "changed_since_plan" });
  });
  test("a source whose ETag changed at the same metadata → changed_since_plan", async () => {
    await expect(planAfterEtagChange("source")).rejects.toMatchObject({ code: "changed_since_plan" });
  });
});

describe("a time we set ourselves (local, microsecond precision) against its source", () => {
  const local = (ns: string) => ({ mtimeNs: ns, mtimePrecision: "us" as const });
  const remote = (ns: string) => ({ mtimeNs: ns, mtimePrecision: "ns" as const });
  test.each([
    ["rounded up to the next microsecond: …123457000 against …123456789", "1732665600123457000", "1732665600123456789"],
    ["short by the double's error: …123456954 against …123456789", "1732665600123456954", "1732665600123456789"],
    ["exactly 1 µs apart", "1732665600123457789", "1732665600123456789"],
  ])("%s → equal, in both orders", (_name, a, b) => {
    expect(timeVerdict(local(a), remote(b))).toBe("equal");
    expect(timeVerdict(remote(b), local(a))).toBe("equal");
  });
  test("1.001 µs apart → newer: the tolerance is the error of setting, not a general slack", () => {
    expect(timeVerdict(local("1732665600123457790"), remote("1732665600123456789"))).toBe("newer");
  });
  test("two nanosecond-precision times 500 ns apart stay different", () => {
    expect(timeVerdict(remote("1732665600123457289"), remote("1732665600123456789"))).toBe("newer");
  });
});
