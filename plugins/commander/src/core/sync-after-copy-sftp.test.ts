// S27 (review): after a copy to SFTP the target's time is the server's write time at second precision (the Remote Hub contract
// has no way to set it). The sync of such a pair must never call the source newer than its own fresh copy.
import { expect, test } from "vitest";
import { parsePosix } from "./path.ts";
import { buildSyncPlan, type SyncRequest } from "./sync.ts";
import { FakeProvider } from "./testing/fake-provider.ts";

const signal = new AbortController().signal;
const file = parsePosix("/a.txt");

async function syncOf(sourceNs: string, targetNs: string) {
  const left = new FakeProvider("host:left");
  const right = new FakeProvider("host:right");
  right.precision = "s";
  left.put(file, Uint8Array.of(1, 2, 3, 4), sourceNs);
  right.put(file, Uint8Array.of(9, 9, 9, 9), targetNs);
  const request: SyncRequest = {
    left: { endpoint: "host:left", path: parsePosix("/") }, right: { endpoint: "host:right", path: parsePosix("/") },
    direction: "left-to-right", by: "size+mtime", includeDeletes: false,
  };
  return buildSyncPlan(request, {
    provider: (id) => (id === "host:left" ? left : right), now: () => new Date("2026-11-28T00:00:00Z"), uuid: () => crypto.randomUUID(),
    protectedPathsFor: () => [], limits: { maxItems: 100, maxDepth: 5 }, initiator: { kind: "owner" },
  }, signal);
}

test("a copy written 0.6 s after the source's time (target at second precision): unknown, not newer, nothing to overwrite", async () => {
  // source …400 ms, target …1.0 s: inside the one-second window of the coarser side.
  const sync = await syncOf("1732665600400000000", "1732665601000000000");
  expect(sync.copies).toEqual([]);
  expect(sync.conflicts.map((conflict) => conflict.reason)).toEqual(["unknown"]);
});

test("a copy written ten seconds later: the target is newer, kept, never overwritten", async () => {
  const sync = await syncOf("1732665600400000000", "1732665610000000000");
  expect(sync.copies).toEqual([]);
  expect(sync.conflicts.map((conflict) => conflict.reason)).toEqual(["target_newer"]);
});

test("a source a full minute newer than the target is the only one that is copied over it", async () => {
  const sync = await syncOf("1732665700000000000", "1732665600000000000");
  expect(sync.copies).toHaveLength(1);
  expect(sync.conflicts).toEqual([]);
});

// The SFTP side after our own copy: same bytes, the target's time is the write time (seconds later), and Remote Hub cannot set it.
for (const direction of ["left-to-right", "right-to-left", "both"] as const) {
  test(`identical content on both sides, SFTP copy written later: ${direction} copies nothing over anything`, async () => {
    const left = new FakeProvider("host:left");
    const right = new FakeProvider("host:right");
    right.precision = "s";
    left.put(file, Uint8Array.of(1, 2, 3, 4), "1732665600400000000");
    right.put(file, Uint8Array.of(1, 2, 3, 4), "1732665660000000000");
    const sync = await buildSyncPlan({
      left: { endpoint: "host:left", path: parsePosix("/") }, right: { endpoint: "host:right", path: parsePosix("/") },
      direction, by: "size+mtime", includeDeletes: false,
    }, {
      provider: (id) => (id === "host:left" ? left : right), now: () => new Date("2026-11-28T00:00:00Z"), uuid: () => crypto.randomUUID(),
      protectedPathsFor: () => [], limits: { maxItems: 100, maxDepth: 5 }, initiator: { kind: "owner" },
    }, signal);
    expect(sync.copies).toEqual([]);
    expect(sync.conflicts).toEqual([]);
  });
}

test("the same pair with different bytes of the same size is still decided by time: the newer source is copied", async () => {
  const sync = await syncOf("1732665700000000000", "1732665600000000000");
  expect(sync.copies).toHaveLength(1);
});
