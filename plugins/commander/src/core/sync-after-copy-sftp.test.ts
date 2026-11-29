// S27 (review): after a copy to SFTP the target's time is the server's write time at second precision (the Remote Hub contract
// has no way to set it). The sync of such a pair must never call the source newer than its own fresh copy.
import { expect, test } from "vitest";
import { parsePosix } from "./path.ts";
import { buildSyncPlan, type SyncRequest } from "./sync.ts";
import { FakeProvider } from "./testing/fake-provider.ts";

const signal = new AbortController().signal;
const file = parsePosix("/a.txt");

export async function syncOf(sourceNs: string, targetNs: string, content: [number[], number[]] = [[1, 2, 3, 4], [9, 9, 9, 9]], direction: SyncRequest["direction"] = "left-to-right") {
  const left = new FakeProvider("host:left");
  const right = new FakeProvider("host:right");
  right.precision = "s";
  left.put(file, Uint8Array.of(...content[0]), sourceNs);
  right.put(file, Uint8Array.of(...content[1]), targetNs);
  const request: SyncRequest = {
    left: { endpoint: "host:left", path: parsePosix("/") }, right: { endpoint: "host:right", path: parsePosix("/") },
    direction, by: "size+mtime", includeDeletes: false,
  };
  const sync = await buildSyncPlan(request, {
    provider: (id) => (id === "host:left" ? left : right), now: () => new Date("2026-11-28T00:00:00Z"), uuid: () => crypto.randomUUID(),
    protectedPathsFor: () => [], limits: { maxItems: 100, maxDepth: 5 }, initiator: { kind: "owner" },
  }, signal);
  const reads = [...left.calls, ...right.calls].filter((call) => call.op === "read" || call.op === "sha256").length;
  return { sync, reads };
}


// The SFTP side after our own copy: the target's time is the write time (seconds later) and Remote Hub cannot set it. By
// size and time such a pair is unknown in every direction: nothing is read, nothing is copied over anything.
for (const direction of ["left-to-right", "right-to-left", "both"] as const) {
  for (const [name, content] of [["identical content", [[1, 2, 3, 4], [1, 2, 3, 4]]], ["different content of the same size", [[1, 2, 3, 4], [9, 9, 9, 9]]]] as const) {
    test(`${name}, SFTP copy written later: ${direction} → unknown, 0 reads, 0 copies`, async () => {
      const { sync, reads } = await syncOf("1732665600400000000", "1732665660000000000", [[...content[0]], [...content[1]]], direction);
      expect(reads).toBe(0);
      expect(sync.copies).toEqual([]);
      expect(sync.conflicts.map((conflict) => conflict.reason)).toEqual(["unknown"]);
    });
  }
}

test("a pair of different sizes is still decided by size and time: the newer source is copied", async () => {
  const { sync, reads } = await syncOf("1732665700000000000", "1732665600000000000", [[1, 2, 3, 4], [1, 2, 3]]);
  expect(reads).toBe(0);
  expect(sync.copies).toHaveLength(1);
});
