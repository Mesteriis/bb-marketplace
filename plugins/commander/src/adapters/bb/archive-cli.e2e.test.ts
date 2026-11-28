import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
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
import { ScanRunner } from "../../core/scan-job.ts";
import { createSqliteScanStore } from "./scan-store-sqlite.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { MemoryJobStore } from "../../core/testing/memory-job-store.ts";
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
import { packToStaging } from "./archive-writer.ts";
import { storedZip } from "./testing/zip-fixture.ts";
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

async function rig(opts: { askPassword?: (id: string) => Promise<Uint8Array | null>; ratio?: number } = {}) {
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
    ...(opts.askPassword ? { askPassword: opts.askPassword } : {}),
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
    runner, store, planner, scans: new ScanRunner(uuid, createSqliteScanStore(db)), grants: createAgentGrants(pluginKv), kv: pluginKv,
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
  return { src, dst, cli, finished, manager, store, ops, planner, uuid, createHelper, kv };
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

const agent = { kind: "agent", threadId: "thread-a" } as const;
const owner = { kind: "owner" } as const;

test.skipIf(!runnable)("an archive the owner opened with a password gives an agent no content: read, plan, sync, checksum, compare and content search are password_required", async () => {
  // A fresh array per ask: the adapter wipes the secret frame it sends.
  const password = async () => new TextEncoder().encode("s3cret-пароль");
  const { src, dst, ops, kv, createHelper, manager } = await rig({ askPassword: password });
  // An AES-256 ZIP of one file, built with the helper, and put on the source.
  const staging = join(tmp, "enc.zip");
  const client = createHelper();
  await client.start();
  const bytes = new TextEncoder().encode("hello");
  await packToStaging(client, {
    format: "zip", stagingPath: staging, encryption: "aes256", password, signal,
    entries: [
      { name: "d", kind: "dir", size: 0n, mtime: 1732665600, mode: 0o755, read: async () => new Uint8Array(0) },
      { name: "d/a.txt", kind: "file", size: 5n, mtime: 1732665600, mode: 0o644, read: async () => bytes },
    ],
  });
  await client.close();
  src.put(parsePosix("/in/enc.zip"), new Uint8Array(readFileSync(staging)), "7");
  const at = { endpoint: "host:src" as EndpointId, path: parsePosix("/in/enc.zip") };
  const { estimateId } = await ops.archiveOpen({ source: at, estimateOnly: true }, owner, signal) as { estimateId: string };
  const opened = await ops.archiveOpen({ source: at, estimateId }, owner, signal) as { endpoint: EndpointId };
  const inside = { endpoint: opened.endpoint, path: parsePosix("/d/a.txt") };
  // The owner, with the password, reads it.
  const mine = await ops.read({ ref: inside, offset: "0", length: 5, mode: "auto" } as never, owner, signal) as { text?: string };
  expect(JSON.stringify(mine)).toContain("hello");

  kv.set("agent-grants", [
    { threadId: "thread-a", endpoint: "host:src", scope: parsePosix("/"), permissions: ["observe", "read"] },
    { threadId: "thread-a", endpoint: "host:dst", scope: parsePosix("/"), permissions: ["observe", "read", "write"] },
  ]);
  const refused = { code: "auth_failed", reason: "password_required" };
  // From here on, every byte the helper decrypts for the open archive goes through the provider's read: none may.
  const decrypted = vi.spyOn(manager.provider(opened.endpoint.slice("archive:".length)), "read");
  const root = { endpoint: opened.endpoint, path: parsePosix("/") };
  // Names and sizes of a ZIP are not encrypted: the listing and the stat work and mark the entry.
  const listed = await ops.list({ ref: root, cursor: null, limit: 10 }, agent, signal);
  expect(listed.entries).toMatchObject([{ name: { t: "d" }, kind: "dir" }]);
  const inner = await ops.list({ ref: { endpoint: opened.endpoint, path: parsePosix("/d") }, cursor: null, limit: 10 }, agent, signal);
  expect(inner.entries).toMatchObject([{ name: { t: "a.txt" }, encrypted: true }]);
  await expect(ops.stat(inside, agent, signal)).resolves.toMatchObject({ encrypted: true });
  const reply = await ops.read({ ref: inside, offset: "0", length: 5, mode: "auto" } as never, agent, signal).catch((e: unknown) => e);
  expect(reply).toMatchObject(refused);
  expect(JSON.stringify(reply)).not.toContain("hello");
  const target = { endpoint: "host:dst" as EndpointId, path: parsePosix("/out") };
  // Every other road to the content goes through the same provider and is refused the same way.
  await expect(ops.createPlan({
    kind: "copy", sources: [inside], targetDir: target, newName: null, conflictPolicy: "ask", verify: "size",
  } as never, agent, signal)).rejects.toMatchObject(refused);
  await expect(ops.createSync({
    left: { endpoint: opened.endpoint, path: parsePosix("/d") }, right: target, direction: "left-to-right", by: "size+mtime", includeDeletes: false,
  } as never, agent, signal)).rejects.toMatchObject(refused);
  await dst.put(parsePosix("/out/a.txt"), new Uint8Array(5), "1");
  await expect(ops.scanTool({ kind: "checksum", ref: inside } as never, agent, signal)).rejects.toMatchObject(refused);
  await expect(ops.scanTool({
    kind: "files", left: inside, right: { endpoint: "host:dst", path: parsePosix("/out/a.txt") }, mode: "bytes",
  } as never, agent, signal)).rejects.toMatchObject(refused);
  await expect(ops.scanTool({
    kind: "search", root: { endpoint: opened.endpoint, path: parsePosix("/d") }, content: { text: "hello", caseSensitive: true }, limits: { maxDepth: 32, maxEntries: 100000 },
  } as never, agent, signal)).rejects.toMatchObject(refused);
  expect(decrypted).not.toHaveBeenCalled();
  expect(dst.contents(parsePosix("/out/a.txt"))).toEqual(new Uint8Array(5));
  expect((await dst.list(parsePosix("/out"), { cursor: null, limit: 10 }, signal)).entries.map((e) => e.name)).toEqual([{ t: "a.txt" }]);
  await manager.close(opened.endpoint.slice("archive:".length)).catch(() => undefined);
});

test.skipIf(!runnable)("100 MiB of zeros (about 1000:1) is refused with limit_exceeded/ratio at the default limit of 100", async () => {
  const { src, ops, createHelper } = await rig();
  const staging = join(tmp, "zeros.zip");
  const client = createHelper();
  await client.start();
  const size = 100n * 1024n * 1024n;
  await packToStaging(client, {
    format: "zip", stagingPath: staging, signal,
    entries: [{ name: "zeros.bin", kind: "file", size, mtime: 1732665600, mode: 0o644, read: async (_offset, length) => new Uint8Array(length) }],
  });
  await client.close();
  src.put(parsePosix("/in/zeros.zip"), new Uint8Array(readFileSync(staging)), "8");
  const at = { endpoint: "host:src" as EndpointId, path: parsePosix("/in/zeros.zip") };
  const { estimateId } = await ops.archiveOpen({ source: at, estimateOnly: true }, owner, signal) as { estimateId: string };
  await expect(ops.archiveOpen({ source: at, estimateId }, owner, signal)).rejects.toMatchObject({ code: "limit_exceeded", reason: "ratio" });
});

// An archive inside an archive: the agent's copy of it goes through the agent's provider too.
async function nested(encrypted: boolean) {
  const password = async () => new TextEncoder().encode("s3cret-пароль");
  const r = await rig({ askPassword: password });
  const inner = storedZip([{ name: "a.txt", data: "hello" }]);
  let outer: Uint8Array;
  if (encrypted) {
    const staging = join(tmp, "outer.zip");
    const client = r.createHelper();
    await client.start();
    await packToStaging(client, {
      format: "zip", stagingPath: staging, encryption: "aes256", password, signal,
      entries: [{ name: "inner.zip", kind: "file", size: BigInt(inner.length), mtime: 1732665600, mode: 0o644, read: async (o, l) => inner.slice(Number(o), Number(o) + l) }],
    });
    await client.close();
    outer = new Uint8Array(readFileSync(staging));
  } else {
    outer = storedZip([{ name: "inner.zip", data: inner }]);
  }
  r.src.put(parsePosix("/in/outer.zip"), outer, "7");
  const at = { endpoint: "host:src" as EndpointId, path: parsePosix("/in/outer.zip") };
  const { estimateId } = await r.ops.archiveOpen({ source: at, estimateOnly: true }, owner, signal) as { estimateId: string };
  const opened = await r.ops.archiveOpen({ source: at, estimateId }, owner, signal) as { endpoint: EndpointId };
  r.kv.set("agent-grants", [{ threadId: "thread-a", endpoint: "host:src", scope: parsePosix("/"), permissions: ["observe", "read"] }]);
  const outerProvider = r.manager.provider(opened.endpoint.slice("archive:".length));
  const reads = vi.spyOn(outerProvider, "read");
  const source = { endpoint: opened.endpoint, path: parsePosix("/inner.zip") };
  return { ...r, source, reads, opened };
}

test.skipIf(!runnable)("an agent cannot open an archive that lies inside an encrypted entry: password_required and not a byte read", async () => {
  const { ops, source, reads, manager } = await nested(true);
  await expect(ops.archiveOpen({ source, estimateOnly: true }, agent, signal)).rejects.toMatchObject({ code: "auth_failed", reason: "password_required" });
  // The manager itself copies for an agent through the agent's provider: refused before the first byte.
  await expect(manager.open(source, signal, { owner: false })).rejects.toMatchObject({ code: "auth_failed", reason: "password_required" });
  expect(reads).not.toHaveBeenCalled();
  expect(manager.views()).toHaveLength(1);
});

test.skipIf(!runnable)("an archive inside a plain archive opens for an agent by the usual rules", async () => {
  const { ops, source, manager } = await nested(false);
  const { estimateId } = await ops.archiveOpen({ source, estimateOnly: true }, agent, signal) as { estimateId: string };
  const inner = await ops.archiveOpen({ source, estimateId }, agent, signal) as { endpoint: EndpointId };
  expect(inner.endpoint).toMatch(/^archive:/);
  expect(manager.views()).toHaveLength(2);
  const listed = await ops.list({ ref: { endpoint: inner.endpoint, path: parsePosix("/") }, cursor: null, limit: 10 }, agent, signal);
  expect(listed.entries.map((e) => e.name)).toEqual([{ t: "a.txt" }]);
});

test.skipIf(!runnable)("an archive the owner opened out of an encrypted entry is the owner's alone: the agent gets no row for it and its provider is never called", async () => {
  const { ops, source, manager, kv } = await nested(true);
  // The owner opens outer.zip (done by nested) and then inner.zip out of its encrypted entry, with the password.
  const { estimateId } = await ops.archiveOpen({ source, estimateOnly: true }, owner, signal) as { estimateId: string };
  const opened = await ops.archiveOpen({ source, estimateId }, owner, signal) as { endpoint: EndpointId };
  const innerProvider = manager.provider(opened.endpoint.slice("archive:".length));
  const calls = [vi.spyOn(innerProvider, "list"), vi.spyOn(innerProvider, "stat"), vi.spyOn(innerProvider, "read")];
  expect(manager.sourceEncrypted(opened.endpoint.slice("archive:".length))).toBe(true);
  // The owner reads it (the password of outer.zip opened the entry); the agent has read on outer.zip only.
  const mine = await ops.read({ ref: { endpoint: opened.endpoint, path: parsePosix("/a.txt") }, offset: "0", length: 5, mode: "auto" } as never, owner, signal);
  expect(JSON.stringify(mine)).toContain("hello");
  calls.forEach((call) => call.mockClear());
  const forbidden = { code: "forbidden", message: "Path is outside the agent's grant" };
  await expect(ops.list({ ref: { endpoint: opened.endpoint, path: parsePosix("/") }, cursor: null, limit: 10 }, agent, signal)).rejects.toMatchObject(forbidden);
  const reply = await ops.read({ ref: { endpoint: opened.endpoint, path: parsePosix("/a.txt") }, offset: "0", length: 5, mode: "auto" } as never, agent, signal).catch((e: unknown) => e);
  expect(reply).toMatchObject(forbidden);
  expect(JSON.stringify(reply)).not.toContain("hello");
  calls.forEach((call) => expect(call).not.toHaveBeenCalled());
  // A grant written for archive:inner itself does not help either: the provider refuses on the session's flag.
  kv.set("agent-grants", [{ threadId: "thread-a", endpoint: opened.endpoint, scope: parsePosix("/"), permissions: ["observe", "read"] }]);
  await expect(ops.list({ ref: { endpoint: opened.endpoint, path: parsePosix("/") }, cursor: null, limit: 10 }, agent, signal)).rejects.toMatchObject(forbidden);
  const direct = await ops.read({ ref: { endpoint: opened.endpoint, path: parsePosix("/a.txt") }, offset: "0", length: 5, mode: "auto" } as never, agent, signal).catch((e: unknown) => e);
  expect(direct).toMatchObject(forbidden);
  expect(JSON.stringify(direct)).not.toContain("hello");
  calls.forEach((call) => expect(call).not.toHaveBeenCalled());
});
