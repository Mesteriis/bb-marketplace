import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { CommanderError } from "../../core/errors.ts";
import { parsePosix, type ResourcePath } from "../../core/path.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { createPacker } from "./pack-stage.ts";

const signal = new AbortController().signal;
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// The helper is a stub that records the pack calls in order; the source is a provider with an integrity barrier.
async function rig(finishRead: (path: string) => Promise<void>) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "commander-packstage-")));
  dirs.push(base);
  const source = new FakeProvider("host:src");
  source.put(parsePosix("/a.txt"), new TextEncoder().encode("abc"), "1");
  source.put(parsePosix("/empty.txt"), new Uint8Array(0), "2");
  source.finishRead = vi.fn(async (path: ResourcePath) => finishRead(path.segments.map((segment) => ("t" in segment ? segment.t : "")).join("/")));
  const calls: string[] = [];
  const helper = {
    request: vi.fn(async (body: { t: string; staging?: string }) => {
      calls.push(body.t);
      if (body.t === "pack_open") writeFileSync(Buffer.from(body.staging!, "base64").toString(), "zip");
      if (body.t === "pack_finish") return { json: { req: 1, t: "ok", size: "3", sha256: "a".repeat(64) }, data: [] };
      return { json: { req: 1, t: "ok" }, data: [] };
    }),
    close: vi.fn(async () => {}),
  };
  const packer = createPacker({
    newDir: async (id) => { const dir = join(base, id); (await import("node:fs")).mkdirSync(dir); return dir; },
    helper: async () => helper as never, provider: () => source, freeBytes: async () => 2n ** 40n, uuid: () => "u1",
  });
  const request = {
    jobId: "923e4567-e89b-42d3-a456-426614174000", format: "zip" as const, entries: [
      { name: "a.txt", kind: "file" as const, source: { endpoint: "host:src" as const, path: parsePosix("/a.txt") }, fingerprint: { size: "3", mtimeNs: "1" } },
      { name: "empty.txt", kind: "file" as const, source: { endpoint: "host:src" as const, path: parsePosix("/empty.txt") }, fingerprint: { size: "0", mtimeNs: "2" } },
    ],
  };
  return { packer, request, calls, source, base };
}

test("the integrity barrier of the source runs for every file, an empty one too, before its entry is closed", async () => {
  const { packer, request, calls, source } = await rig(async () => {});
  const staged = await packer.stage(request, signal);
  expect((source.finishRead as unknown as { mock: { calls: unknown[][] } }).mock.calls).toHaveLength(2);
  // The helper sees: open, then for each file add, (data), end — the barrier comes before each end.
  expect(calls).toEqual(["pack_open", "pack_add", "pack_data", "pack_end_entry", "pack_add", "pack_end_entry", "pack_finish"]);
  await staged.dispose();
});

test("a failed barrier aborts the pack, removes the staging directory and publishes nothing", async () => {
  const { packer, request, calls, base } = await rig(async (path) => {
    if (path === "empty.txt") throw new CommanderError("invalid_archive", "CRC mismatch", false, "crc_mismatch");
  });
  await expect(packer.stage(request, signal)).rejects.toMatchObject({ code: "invalid_archive", reason: "crc_mismatch" });
  expect(calls).toContain("pack_abort");
  expect(calls).not.toContain("pack_finish");
  expect(readdirSync(base)).toEqual([]);
  expect(existsSync(join(base, "pack-u1"))).toBe(false);
});
