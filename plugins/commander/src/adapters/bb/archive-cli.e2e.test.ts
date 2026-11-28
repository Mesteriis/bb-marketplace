import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginKvStorage } from "@get-bb/plugin-sdk";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentJobStore } from "../../core/job-store.ts";
import { JobRunner } from "../../core/job-runner.ts";
import type { EndpointId } from "../../core/model.ts";
import { parsePosix } from "../../core/path.ts";
import type { PlannerDeps } from "../../core/planner.ts";
import type { FileProvider } from "../../core/provider.ts";
import type { ScanRunner } from "../../core/scan-job.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { MemoryJobStore } from "../../core/testing/memory-job-store.ts";
import { EXTRACT_LIMITS } from "../../core/archive-guard.ts";
import { createAgentGrants } from "./agent-grants.ts";
import { ArchiveHelperClient, type HelperProcess } from "./archive-helper.ts";
import { checkHelperIntegrity } from "./archive-helper-integrity.ts";
import { createArchiveDirs } from "./archive-dirs.ts";
import { createArchiveManager } from "./archive-manager.ts";
import { createArchiveRegistry } from "./archive-registry.ts";
import type { ArchiveRuntime } from "./archive-runtime.ts";
import { registerCli } from "./cli.ts";
import type { Endpoints } from "./endpoints.ts";
import { MIGRATIONS } from "./migrations.ts";
import { createPacker } from "./pack-stage.ts";
import { createOperations } from "./rpc-handlers.ts";
import Database from "better-sqlite3";

// `pack` and `extract` of the CLI against the real helper: three files into a ZIP, and the ZIP out again.
const BIN = join(dirname(fileURLToPath(import.meta.url)), "../../../bin/commander-archive-helper");
const runnable = process.platform === "darwin" && process.arch === "arm64" && existsSync(BIN);
const signal = new AbortController().signal;
let tmp: string;
let db: Database.Database;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "commander-cli-")));
  db = new Database(join(tmp, "db.sqlite"));
  db.transaction(() => { for (const sql of MIGRATIONS) db.exec(sql); })();
});
afterEach(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function rig() {
  const src = new FakeProvider("host:src");
  const dst = new FakeProvider("host:dst");
  for (const dir of ["/in", "/in/c"]) await src.mkdir(parsePosix(dir), signal);
  await dst.mkdir(parsePosix("/out"), signal);
  src.put(parsePosix("/in/a.txt"), new TextEncoder().encode("abc"), "1");
  src.put(parsePosix("/in/b.bin"), new Uint8Array(1024 * 1024), "2");
  src.put(parsePosix("/in/c/ä.txt"), new Uint8Array(0), "3");
  const provider = (id: string): FileProvider => (id === "host:src" ? src : id === "host:dst" ? dst : manager.provider(id.slice("archive:".length)));
  const dirs = createArchiveDirs({ tmpdir: tmp, installId: "i", pid: process.pid, uid: process.getuid!(), readStart: async () => "ME" });
  await dirs.init();
  const createHelper = () => new ArchiveHelperClient({
    binPath: BIN, helperVersion: "0.1.0", platform: process.platform, arch: process.arch,
    spawn: (command, args, options) => spawn(command, args, { ...options, stdio: ["pipe", "pipe", "pipe"] }) as unknown as HelperProcess,
    integrity: checkHelperIntegrity, requestTimeoutMs: 30_000,
  });
  const freeBytes = async (dir: string) => { const s = await statfs(dir); return BigInt(s.bavail) * BigInt(s.bsize); };
  let ids = 0;
  const uuid = () => "923e4567-e89b-42d3-a456-" + String(++ids).padStart(12, "0");
  const manager = createArchiveManager({
    registry: createArchiveRegistry({ db, jobs: new MemoryJobStore(), uuid }), dirs, sourceProvider: provider, createHelper, freeBytes, uuid,
    // The default ratio limit (100:1) refuses a deflated 1 MiB of zeros (about 1000:1): this roundtrip raises it.
    limits: () => ({ ...EXTRACT_LIMITS, maxRatio: 1100 }),
  });
  const packer = createPacker({
    newDir: (id) => dirs.newCopyDir(id), helper: async () => { const c = createHelper(); await c.start(); return c; },
    provider, freeBytes, uuid,
  });
  const store = Object.assign(new MemoryJobStore(), {
    hasOwnerApproval: () => false, approvalQueueSize: () => ({ thread: 0, total: 0 }), listUnknownPage: async () => ({ jobs: [] }),
  }) as unknown as AgentJobStore;
  const planner: PlannerDeps = {
    provider, now: () => new Date("2026-11-28T00:00:00.000Z"), uuid, limits: { maxItems: 1000, maxDepth: 16 }, protectedPathsFor: () => [],
  };
  const runner = new JobRunner({ store, provider, now: planner.now, uuid, chunkBytes: 1024 * 1024, retryDelay: async () => {}, onEvent: () => {}, packer });
  const kv = new Map<string, unknown>();
  const pluginKv = { get: async (k: string) => kv.get(k), set: async (k: string, v: unknown) => { kv.set(k, v); } } as unknown as PluginKvStorage;
  const archives = { manager, gate: { provide: vi.fn(), cancel: vi.fn() }, packer } as unknown as ArchiveRuntime;
  const ops = createOperations({
    endpoints: {
      prepare: async () => {}, provider,
      list: async () => [],
    } as unknown as Endpoints,
    runner, store, planner, scans: {} as ScanRunner, grants: createAgentGrants(pluginKv), kv: pluginKv,
    publish: () => {}, ready: async () => {}, isManaged: () => false, archives,
  });
  let spec: { run(argv: string[], ctx: { signal: AbortSignal }): Promise<{ stdout: string }> } | null = null;
  registerCli({ register: (value: unknown) => { spec = value as typeof spec; } } as never, ops);
  // The command line as typed: `bb makosh-commander <argv>`.
  const cli = async (...argv: string[]) => {
    const out = await spec!.run(argv, { signal } as never);
    if (typeof out.stdout !== "string") throw new Error("no stdout: " + argv.join(" ") + " " + JSON.stringify(out));
    return JSON.parse(out.stdout) as Record<string, any>;
  };
  const finished = (id: string) => vi.waitFor(async () => {
    const job = (await store.get(id))!;
    expect(["completed", "failed"]).toContain(job.state);
    return job;
  }, { timeout: 30_000 });
  return { src, dst, cli, finished, manager, store };
}

test.skipIf(!runnable)("CLI pack, then extract: the same three names, sizes and SHA-256", async () => {
  const { src, dst, cli, finished, manager } = await rig();
  const plan = await cli("pack", "host:src", "/in", "out.zip", "a.txt", "b.bin", "c");
  expect(plan.kind).toBe("pack");
  const packJob = await cli("run", plan.id, plan.digest);
  expect((await finished(packJob.id)).state).toBe("completed");
  const archive = src.contents(parsePosix("/in/out.zip"));
  expect(archive).not.toBeNull();
  expect(src.temporaryCount).toBe(0);

  const estimate = await cli("extract", "host:src", "/in/out.zip", "host:dst", "/out");
  expect(estimate).toMatchObject({ estimateId: expect.stringMatching(/^[0-9a-f-]{36}$/), bytesPlanned: String(archive!.length) });
  const extraction = await cli("extract", "host:src", "/in/out.zip", "host:dst", "/out", "--estimate", estimate.estimateId);
  expect(extraction.kind).toBe("copy");
  const extractJob = await cli("run", extraction.id, extraction.digest);
  expect((await finished(extractJob.id)).state).toBe("completed");

  const read = (path: string) => dst.contents(parsePosix(path))!;
  expect(new TextDecoder().decode(read("/out/a.txt"))).toBe("abc");
  expect([read("/out/a.txt").length, read("/out/b.bin").length, read("/out/c/ä.txt").length]).toEqual([3, 1048576, 0]);
  expect(sha(read("/out/a.txt"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  expect(sha(read("/out/b.bin"))).toBe("30e14955ebf1352266dc2ff8067e68104607e750abb9d3b36582b8af909fcb58");
  expect(sha(read("/out/c/ä.txt"))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  const listed = await dst.list(parsePosix("/out"), { cursor: null, limit: 100 }, signal);
  expect(listed.entries.map((entry) => ("t" in entry.name ? entry.name.t : "?") + ":" + entry.kind).sort()).toEqual(["a.txt:file", "b.bin:file", "c:dir"]);
  await manager.close("923e4567-e89b-42d3-a456-000000000001").catch(() => undefined);
});
