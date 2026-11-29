import Database from "better-sqlite3";
import { lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CommanderError } from "../../core/errors.ts";
import type { ResourceRef } from "../../core/model.ts";
import { parsePosix } from "../../core/path.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { MemoryJobStore } from "../../core/testing/memory-job-store.ts";
import { createArchiveDirs } from "./archive-dirs.ts";
import { createArchiveManager, type HelperLike } from "./archive-manager.ts";
import { createArchiveRegistry } from "./archive-registry.ts";
import { MIGRATIONS } from "./migrations.ts";

const ID = "123e4567-e89b-42d3-a456-426614174000";
const signal = new AbortController().signal;
const ref: ResourceRef = { endpoint: "host:abc", path: parsePosix("/data/a.zip") };
const bytes = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);
const b64 = (s: string) => Buffer.from(s).toString("base64");

let tmp: string;
let db: Database.Database;
let source: FakeProvider;

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "commander-manager-")));
  db = new Database(join(tmp, "db.sqlite"));
  db.transaction(() => { for (const sql of MIGRATIONS) db.exec(sql); })();
  source = new FakeProvider("host:abc");
  source.put(ref.path, bytes, "5");
});
afterEach(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

class FakeHelper implements HelperLike {
  requests: Array<Record<string, unknown>> = [];
  closed = false;
  failNext: CommanderError | null = null;
  async start() { return { rlimitAs: "not_enforced" as const }; }
  async request(body: Record<string, unknown> & { t: string }) {
    this.requests.push(body);
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      throw error;
    }
    if (body.t === "open") return { json: { t: "ok", req: 1, entries: 2, encrypted: false }, data: [] };
    return { json: { t: "ok", req: 1, entries: [], cursor: null }, data: [] };
  }
  async close() { this.closed = true; }
}

async function make(over: { maxArchiveFileBytes?: number; freeBytes?: bigint; now?: () => Date } = {}) {
  const dirs = createArchiveDirs({ tmpdir: tmp, installId: "i", pid: process.pid, uid: process.getuid!(), readStart: async () => "ME" });
  await dirs.init();
  const registry = createArchiveRegistry({ db, jobs: new MemoryJobStore(), uuid: () => ID });
  const helpers: FakeHelper[] = [];
  const manager = createArchiveManager({
    registry, dirs, sourceProvider: () => source,
    createHelper: () => { const h = new FakeHelper(); helpers.push(h); return h; },
    maxArchiveFileBytes: over.maxArchiveFileBytes ?? 10 * 2 ** 30,
    freeBytes: async () => over.freeBytes ?? 10n * 2n ** 40n,
    now: over.now ?? (() => new Date()),
    uuid: () => ID,
  });
  return { manager, dirs, registry, helpers };
}

test("copies even a local archive into a private directory and opens it by root and segments with the copy's own fingerprint", async () => {
  const { manager, dirs, registry, helpers } = await make();
  const opened = await manager.open(ref, signal);
  expect(opened).toMatchObject({ archiveId: ID, endpoint: "archive:" + ID });
  const copyDir = join(dirs.runDir, ID);
  expect(lstatSync(copyDir).mode & 0o777).toBe(0o700);
  const copy = join(copyDir, "archive.bin");
  expect(lstatSync(copy).mode & 0o777).toBe(0o600);
  expect(new Uint8Array(readFileSync(copy))).toEqual(bytes);
  const stat = lstatSync(copy, { bigint: true });
  const open = helpers[0]!.requests.find((r) => r.t === "open")!;
  expect(open).toMatchObject({
    rootB64: b64(copyDir), segmentsB64: [b64("archive.bin")], format: "auto",
    limits: { maxTotalBytes: 10 * 2 ** 30, maxEntries: 100_000, maxRatio: 100 },
    expect: { size: "1000", mtimeNs: String(stat.mtimeNs), dev: String(stat.dev), ino: String(stat.ino) },
  });
  expect(registry.get(ID)).toEqual({ source: ref, fingerprint: { size: "1000", mtimeNs: "5" } });
});

test("a changed source file is changed_since_plan on the next read of the archive and the helper is not asked", async () => {
  const { manager, helpers } = await make();
  await manager.open(ref, signal);
  const provider = manager.provider(ID);
  source.put(ref.path, bytes, "6");
  const before = helpers[0]!.requests.length;
  await expect(provider.list(parsePosix("/"), { cursor: null, limit: 10 }, signal)).rejects.toMatchObject({ code: "changed_since_plan" });
  expect(helpers[0]!.requests.length).toBe(before);
});

test("refuses a source larger than the archive file limit and leaves no copy", async () => {
  const { manager, dirs } = await make({ maxArchiveFileBytes: 999 });
  await expect(manager.open(ref, signal)).rejects.toMatchObject({ code: "limit_exceeded", reason: "total_bytes" });
  expect(existsSync(join(dirs.runDir, ID))).toBe(false);
});

test("refuses when the disk cannot hold the copy with the reserve", async () => {
  const { manager, dirs } = await make({ freeBytes: 1000n + 64n * 1024n * 1024n - 1n });
  await expect(manager.open(ref, signal)).rejects.toMatchObject({ code: "no_space" });
  expect(existsSync(join(dirs.runDir, ID))).toBe(false);
});

test("a source that changes while it is copied fails and removes the copy", async () => {
  const { manager, dirs } = await make();
  vi.spyOn(source, "read").mockImplementationOnce(async () => {
    source.put(ref.path, bytes, "9");
    return bytes.slice(0, 500);
  });
  await expect(manager.open(ref, signal)).rejects.toMatchObject({ code: "changed_since_plan" });
  expect(existsSync(join(dirs.runDir, ID))).toBe(false);
});

test("a helper that cannot open the archive leaves no copy and no registry row", async () => {
  const { manager, dirs, registry } = await make();
  const helper = new FakeHelper();
  helper.failNext = new CommanderError("invalid_archive", "dup", false, "duplicate_name");
  const dirsRun = dirs.runDir;
  const again = createArchiveManager({
    registry, dirs, sourceProvider: () => source, createHelper: () => helper,
    maxArchiveFileBytes: 2 ** 30, freeBytes: async () => 2n ** 40n, now: () => new Date(), uuid: () => ID,
  });
  void manager;
  await expect(again.open(ref, signal)).rejects.toMatchObject({ code: "invalid_archive", reason: "duplicate_name" });
  expect(readdirSync(dirsRun).filter((n) => n !== "lock")).toEqual([]);
  expect(registry.get(ID)).toBeNull();
  expect(helper.closed).toBe(true);
});

test("close removes the copy, stops the helper and starts the retention clock", async () => {
  const { manager, dirs, helpers, registry } = await make();
  await manager.open(ref, signal);
  const release = vi.spyOn(registry, "release");
  await manager.close(ID);
  expect(helpers[0]!.closed).toBe(true);
  expect(existsSync(join(dirs.runDir, ID))).toBe(false);
  expect(release).toHaveBeenCalledWith(ID);
  expect(() => manager.provider(ID)).toThrow();
});

test("after a helper crash the next request restarts it, and a fourth restart within five minutes is refused", async () => {
  let clock = Date.UTC(2026, 10, 27);
  const { manager, helpers } = await make({ now: () => new Date(clock) });
  await manager.open(ref, signal);
  const provider = manager.provider(ID);
  const crash = () => new CommanderError("internal", "stopped", true, "helper_crashed");
  const list = () => provider.list(parsePosix("/"), { cursor: null, limit: 10 }, signal);
  for (let restart = 1; restart <= 3; restart++) {
    helpers.at(-1)!.failNext = crash();
    await expect(list()).rejects.toMatchObject({ reason: "helper_crashed" });
    await expect(list()).resolves.toBeDefined();
    expect(helpers).toHaveLength(1 + restart);
    clock += 60_000;
  }
  helpers.at(-1)!.failNext = crash();
  await expect(list()).rejects.toMatchObject({ reason: "helper_crashed" });
  await expect(list()).rejects.toMatchObject({ code: "unsupported", reason: "archives_unavailable" });
  expect(helpers).toHaveLength(4);
  clock += 5 * 60_000;
  await manager.close(ID);
});

test("the estimate's version is checked before the first byte is read", async () => {
  const { manager, dirs } = await make();
  const read = vi.spyOn(source, "read");
  await expect(manager.open(ref, signal, { owner: true, expect: { size: "1000", mtimeNs: "6" } }))
    .rejects.toMatchObject({ code: "changed_since_plan", message: "The archive file changed; estimate again" });
  await expect(manager.open(ref, signal, { owner: true, expect: { size: "999", mtimeNs: "5" } }))
    .rejects.toMatchObject({ code: "changed_since_plan" });
  expect(read).not.toHaveBeenCalled();
  expect(existsSync(join(dirs.runDir, ID))).toBe(false);
  await expect(manager.open(ref, signal, { owner: true, expect: { size: "1000", mtimeNs: "5" } })).resolves.toMatchObject({ archiveId: ID });
});

test("a cold archive: id is not copied again by itself: it asks for a new estimate, and reads nothing", async () => {
  const first = await make();
  await first.manager.open(ref, signal);
  await first.manager.close(ID);
  const read = vi.spyOn(source, "read");
  // A new manager after a restart: the registry row survives, the copy does not.
  const second = createArchiveManager({
    registry: first.registry, dirs: first.dirs, sourceProvider: () => source, createHelper: () => new FakeHelper(),
    maxArchiveFileBytes: 2 ** 30, freeBytes: async () => 2n ** 40n, now: () => new Date(), uuid: () => "223e4567-e89b-42d3-a456-426614174000",
  });
  expect(() => second.provider(ID)).toThrowError(expect.objectContaining({ code: "consent_required" }));
  expect(() => second.provider("323e4567-e89b-42d3-a456-426614174000")).toThrowError(expect.objectContaining({ code: "not_found" }));
  expect(second.known(ID)).toBe(true);
  expect(read).not.toHaveBeenCalled();
});

test("resuming reopens the same archive id from the registry after a confirmed estimate, and checks the stored version first", async () => {
  const first = await make();
  await first.manager.open(ref, signal);
  await first.manager.close(ID);
  const second = createArchiveManager({
    registry: first.registry, dirs: first.dirs, sourceProvider: () => source, createHelper: () => new FakeHelper(),
    maxArchiveFileBytes: 2 ** 30, freeBytes: async () => 2n ** 40n, now: () => new Date(), uuid: () => "223e4567-e89b-42d3-a456-426614174000",
  });
  source.put(ref.path, bytes, "6");
  const read = vi.spyOn(source, "read");
  await expect(second.resume(ID, signal, { owner: true })).rejects.toMatchObject({ code: "changed_since_plan" });
  expect(read).not.toHaveBeenCalled();
  source.put(ref.path, bytes, "5");
  const opened = await second.resume(ID, signal, { owner: true });
  expect(opened).toMatchObject({ archiveId: ID, endpoint: "archive:" + ID });
  expect(second.provider(ID).endpoint.id).toBe("archive:" + ID);
  await expect(second.resume("323e4567-e89b-42d3-a456-426614174000", signal, { owner: true })).rejects.toMatchObject({ code: "not_found" });
});

test("the archive's endpoint carries the archive's file name and the machine of its source, not an internal word", async () => {
  const { manager } = await make();
  await manager.open(ref, signal);
  expect(manager.provider(ID).endpoint).toMatchObject({ label: "a.zip", machine: "host:abc", readOnly: true, provider: "archive" });
  expect(JSON.stringify(manager.views())).not.toContain("server");
});

test("the integrity barrier of the source runs before a copy reaches the helper; a failed barrier leaves no copy and no session", async () => {
  const { manager, helpers, dirs } = await make();
  source.finishRead = vi.fn(async () => { throw new CommanderError("invalid_archive", "CRC mismatch", false, "crc_mismatch"); });
  await expect(manager.open(ref, signal, { owner: true })).rejects.toMatchObject({ code: "invalid_archive", reason: "crc_mismatch" });
  expect(source.finishRead).toHaveBeenCalledTimes(1);
  expect(helpers).toHaveLength(0);
  expect(manager.views()).toEqual([]);
  expect(readdirSync(dirs.runDir).filter((name) => name !== "lock")).toEqual([]);
  // A source that passes its barrier is copied and opened as before.
  source.finishRead = vi.fn(async () => {});
  await expect(manager.open(ref, signal, { owner: true })).resolves.toMatchObject({ archiveId: ID });
  expect(source.finishRead).toHaveBeenCalledTimes(1);
});

test("an archive opened out of an encrypted entry is the owner's from the moment its session exists: no row, no agent provider, even before the helper has started", async () => {
  const { manager } = await make();
  const encryptedStat = source.stat.bind(source);
  source.stat = async (path, abort) => {
    const entry = await encryptedStat(path, abort);
    return entry && { ...entry, encrypted: true };
  };
  // The helper's start is held, so the session is already in the map while the open is still running.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const slow = createArchiveManager({
    registry: createArchiveRegistry({ db, jobs: new MemoryJobStore(), uuid: () => ID }),
    dirs: await (async () => { const d = createArchiveDirs({ tmpdir: tmp, installId: "slow", pid: process.pid, uid: process.getuid!(), readStart: async () => "ME" }); await d.init(); return d; })(),
    sourceProvider: () => source,
    createHelper: () => Object.assign(new FakeHelper(), { start: async () => { await held; return { rlimitAs: "not_enforced" as const }; } }),
    freeBytes: async () => 10n * 2n ** 40n, uuid: () => ID,
  });
  const opening = slow.open(ref, signal, { owner: true });
  await vi.waitFor(() => expect(slow.views()).toHaveLength(1));
  expect(slow.sourceEncrypted(ID)).toBe(true);
  expect(() => slow.agentProvider(ID)).toThrowError(expect.objectContaining({ code: "permission_denied", message: "Path is outside the agent's grant" }));
  release();
  await opening;
  expect(slow.sourceEncrypted(ID)).toBe(true);
  expect(() => slow.agentProvider(ID)).toThrowError(expect.objectContaining({ code: "permission_denied" }));
  void manager;
});

test("a resume of an archive from an encrypted entry is the owner's from the moment its session exists, too", async () => {
  const encryptedStat = source.stat.bind(source);
  source.stat = async (path, abort) => {
    const entry = await encryptedStat(path, abort);
    return entry && { ...entry, encrypted: true };
  };
  let hold = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const dirs = createArchiveDirs({ tmpdir: tmp, installId: "resume", pid: process.pid, uid: process.getuid!(), readStart: async () => "ME" });
  await dirs.init();
  const manager = createArchiveManager({
    registry: createArchiveRegistry({ db, jobs: new MemoryJobStore(), uuid: () => ID }), dirs, sourceProvider: () => source,
    createHelper: () => Object.assign(new FakeHelper(), { start: async () => { if (hold) await held; return { rlimitAs: "not_enforced" as const }; } }),
    freeBytes: async () => 10n * 2n ** 40n, uuid: () => ID,
  });
  await manager.open(ref, signal, { owner: true });
  await manager.close(ID);
  hold = true;
  const resuming = manager.resume(ID, signal, { owner: true });
  await vi.waitFor(() => expect(manager.views()).toHaveLength(1));
  expect(manager.sourceEncrypted(ID)).toBe(true);
  expect(() => manager.agentProvider(ID)).toThrowError(expect.objectContaining({ code: "permission_denied" }));
  release();
  await resuming;
});

// S25: the ETag of the archive file travels to every check of the copy, not only size and mtime.
test("the ETag of the archive file changes while it is copied (same size, mtime and bytes) → changed_since_plan and no copy is left", async () => {
  const { manager, dirs } = await make();
  source.put(ref.path, bytes, "5", "\"v1\"");
  const reads = vi.spyOn(source, "read");
  let swapped = false;
  source.delay = async (op) => {
    if (op === "read" && !swapped) { swapped = true; source.put(ref.path, bytes, "5", "\"v2\""); }
  };
  await expect(manager.open(ref, signal)).rejects.toMatchObject({ code: "changed_since_plan" });
  // The provider itself is asked to check the version on the read.
  expect(reads.mock.calls[0]?.[3]).toEqual({ size: "1000", mtimeNs: "5", version: "\"v1\"" });
  expect(existsSync(join(dirs.runDir, ID))).toBe(false);
});

test("the version reaches the integrity barrier, and an ETag that changes after the last read is caught by the final check", async () => {
  const { manager, dirs } = await make();
  source.put(ref.path, bytes, "5", "\"v1\"");
  const finish = vi.fn(async (_path: unknown, _expect: unknown, _signal: unknown) => { source.put(ref.path, bytes, "5", "\"v2\""); });
  source.finishRead = finish;
  await expect(manager.open(ref, signal)).rejects.toMatchObject({ code: "changed_since_plan" });
  expect(finish.mock.calls[0]?.[1]).toEqual({ size: "1000", mtimeNs: "5", version: "\"v1\"" });
  expect(existsSync(join(dirs.runDir, ID))).toBe(false);
});

test("an ETag that vanished from the archive file between the owner's estimate and the copy is not the confirmed version", async () => {
  const { manager } = await make();
  source.put(ref.path, bytes, "5");
  await expect(manager.open(ref, signal, { expect: { size: "1000", mtimeNs: "5", version: "\"v1\"" } }))
    .rejects.toMatchObject({ code: "changed_since_plan" });
});

test("the ETag of the archive file is part of the session: it changes after the open at the same size and mtime → changed_since_plan, the helper is not asked", async () => {
  const { manager, helpers } = await make();
  source.put(ref.path, bytes, "5", "\"v1\"");
  await manager.open(ref, signal);
  const provider = manager.provider(ID);
  source.put(ref.path, bytes, "5", "\"v2\"");
  const before = helpers[0]!.requests.length;
  await expect(provider.list(parsePosix("/"), { cursor: null, limit: 10 }, signal)).rejects.toMatchObject({ code: "changed_since_plan" });
  expect(helpers[0]!.requests.length).toBe(before);
});

test("the registry keeps the ETag next to size and mtime", async () => {
  const { manager, registry } = await make();
  source.put(ref.path, bytes, "5", "\"v1\"");
  await manager.open(ref, signal);
  expect(registry.get(ID)).toEqual({ source: ref, fingerprint: { size: "1000", mtimeNs: "5", version: "\"v1\"" } });
});
