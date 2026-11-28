// S22: an archive entry is a sequential stream. The copy loop must not open a read window on it: every out-of-order
// read would open a stream of its own and wind it from 0 (quadratic unpacking, all four streams taken by one copy).
import { expect, test, vi } from "vitest";
import { JobRunner } from "../../core/job-runner.ts";
import { planDigest, type Endpoint, type OperationPlan } from "../../core/model.ts";
import { parsePosix } from "../../core/path.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { MemoryJobStore } from "../../core/testing/memory-job-store.ts";
import { CommanderError } from "../../core/errors.ts";
import type { ArchiveEntry } from "../../core/wire/archive-protocol.ts";
import { ArchiveProvider, type ArchiveRpc } from "./archive-provider.ts";

const mib = 1024 * 1024;
const ENDPOINT: Endpoint = {
  id: "archive:123e4567-e89b-42d3-a456-426614174000", provider: "archive", label: "a.zip", machine: "server",
  hostId: null, readOnly: true, caseSensitive: true,
};
const b64 = (text: string) => Buffer.from(text).toString("base64");
const entry = (id: number, name: string, size: number): ArchiveEntry => ({
  id, nameB64: b64(name), name, nameLossy: false, kind: "file", size: String(size), csize: String(size),
  mtime: 1732665600, mode: 0o644, encrypted: false,
});

/** A helper that hands out `fill` bytes, honours at most four streams, and counts the bytes it served. */
function helper(sizes: Record<string, number>) {
  const names = Object.keys(sizes);
  const streams = new Map<number, { id: number; pos: number }>();
  let next = 1;
  let served = 0;
  const rpc: ArchiveRpc = {
    request: vi.fn(async (body: { t: string; [key: string]: unknown }) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      switch (body.t) {
        case "stat": {
          const index = names.indexOf(Buffer.from(body.nameB64 as string, "base64").toString());
          return { json: { req: 1, t: "ok", entry: entry(index, names[index]!, sizes[names[index]!]!) }, data: [] };
        }
        case "read_open": {
          if (streams.size >= 4) throw new CommanderError("limit_exceeded", "Too many open streams", true, "too_many_streams");
          const stream = next++;
          streams.set(stream, { id: body.id as number, pos: 0 });
          return { json: { req: 1, t: "ok", stream, size: String(sizes[names[body.id as number]!]) }, data: [] };
        }
        case "read": {
          const s = streams.get(body.stream as number)!;
          const n = Math.min(body.length as number, sizes[names[s.id]!]! - s.pos);
          s.pos += n;
          served += n;
          return { json: { req: 1, t: "ok", pos: s.pos }, data: [new Uint8Array(n).fill(7)] };
        }
        case "read_finish": {
          const s = streams.get(body.stream as number)!;
          return { json: { req: 1, t: "ok", size: String(s.pos), crc32: 0, aes_auth: null }, data: [] };
        }
        case "read_close": streams.delete(body.stream as number); return { json: { req: 1, t: "ok" }, data: [] };
        default: throw new Error(body.t);
      }
    }) as unknown as ArchiveRpc["request"],
  };
  return { rpc, served: () => served, streams };
}

test("unpacking a 64 MiB entry asks the helper for its size plus at most one chunk, and a second reader is never refused", async () => {
  const size = 64 * mib;
  const h = helper({ "big.bin": size, "other.bin": 8 * mib });
  const archive = new ArchiveProvider({ endpoint: ENDPOINT, rpc: h.rpc, verifySource: async () => {} });
  const to = new FakeProvider("host:to");
  const path = parsePosix("/big.bin");
  const unsigned: Omit<OperationPlan, "digest"> = {
    id: "123e4567-e89b-42d3-a456-426614174000", createdAt: "2026-11-27T00:00:00.000Z", initiator: { kind: "owner" },
    kind: "copy", sourceEndpoint: ENDPOINT.id, targetEndpoint: "host:to",
    targetDir: { endpoint: "host:to", path: { segments: [] } },
    items: [{
      source: { endpoint: ENDPOINT.id, path }, target: { endpoint: "host:to", path: parsePosix("/b") }, kind: "file",
      fingerprint: { size: String(size), mtimeNs: "1732665600000000000" }, expectTarget: "absent",
    }],
    route: "relay-server", conflictPolicy: "ask", verify: "size", totalBytes: String(size),
  };
  const plan = { ...unsigned, digest: await planDigest(unsigned) };
  const store = new MemoryJobStore();
  const runner = new JobRunner({
    store, provider: (id) => id === ENDPOINT.id ? archive : to, now: () => new Date("2026-11-27T00:00:00.000Z"),
    uuid: () => "223e4567-e89b-42d3-a456-000000000001", onEvent: () => {},
  });
  const { id } = await runner.submit(plan);
  // A second reader of the same archive while the copy runs.
  const other = await archive.read(parsePosix("/other.bin"), 0n, 4 * mib, { size: String(8 * mib), mtimeNs: "1732665600000000000" }, new AbortController().signal);
  expect(other.length).toBe(4 * mib);
  await vi.waitFor(async () => expect((await store.get(id))!.state).toBe("completed"), { timeout: 20_000 });
  expect(to.contents(parsePosix("/b"))!.byteLength).toBe(size);
  // The copy read 64 MiB; the second reader took one 4 MiB chunk of its own entry.
  expect(h.served()).toBeLessThanOrEqual(size + 4 * mib);
  expect(h.streams.size).toBeLessThanOrEqual(1);
}, 30_000);
