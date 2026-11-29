// S31 (task 13): the heavy runs on the provider stands: 1 GiB in both directions through the job runner, and many small
// files in one plan. They run only with COMMANDER_STAND_HEAVY=1 on top of COMMANDER_STAND=<proto> (the ordinary stand run
// must not move a gibibyte): `describeHeavy` is `describe.skip` otherwise.
//
// The data is the deterministic stream of src/adapters/bb/testing/stream-fixture.ts: its SHA-256 is a literal, written
// down there and checked by an independent implementation (python3), so the transfer is checked against the literal and
// not against a hash the same run computed. (scripts/gen-fixtures.mjs makes random bytes and has no fixed digest.)
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { cpus, loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, vi } from "vitest";
import { JobRunner } from "../../src/core/job-runner.ts";
import { entryFingerprint, planDigest, type Endpoint, type OperationPlan } from "../../src/core/model.ts";
import { parsePosix, type ResourcePath } from "../../src/core/path.ts";
import type { FileProvider } from "../../src/core/provider.ts";
import { MemoryJobStore } from "../../src/core/testing/memory-job-store.ts";
import { HostFsContract } from "../../src/core/wire/host-fs.ts";
import { createHostFs } from "../../src/adapters/bb/host-fs/index.ts";
import { createLocalProvider } from "../../src/adapters/bb/local-provider.ts";
import { STREAM_FIXTURE_SHA256, writeStreamFixture } from "../../src/adapters/bb/testing/stream-fixture.ts";

export const heavyEnabled = process.env.COMMANDER_STAND_HEAVY === "1";
/** `describe` that runs only on a heavy run. */
export const describeHeavy = heavyEnabled ? describe : describe.skip;

const MIB = 1024 * 1024;
const localEndpoint: Endpoint = { id: "host:heavy", provider: "local", label: "Heavy host", machine: "Heavy", hostId: "heavy", readOnly: false, caseSensitive: true };

export interface HeavyLocal {
  provider: FileProvider;
  endpoint: Endpoint;
  /** Absolute directory that holds the generated fixture. */
  dir: string;
  /** Absolute directory the download goes into (empty at the start). */
  out: string;
  root: (absolute: string) => ResourcePath;
  close(): Promise<void>;
}

export async function localSide(): Promise<HeavyLocal> {
  const base = await mkdtemp(join(await realpath(tmpdir()), "commander-heavy-"));
  const dir = join(base, "src");
  const out = join(base, "out");
  await mkdir(dir); await mkdir(out);
  const host = createHostFs();
  const harness = experimental_createHostEntryHarness(experimental_defineHostEntry({ contract: HostFsContract, handlers: host.rpcHandlers, dispose: host.dispose }));
  const provider = createLocalProvider(localEndpoint, { call: async (method, input, options) => harness.experimental_call(method, input, { signal: options.signal }) });
  return { provider, endpoint: localEndpoint, dir, out, root: parsePosix, close: async () => { await rm(base, { recursive: true, force: true }); } };
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export interface Machine { date: string; host: string; cpus: number }
export const machine = (): Machine => ({
  date: new Date().toISOString(), host: `${process.platform}/${process.arch} node ${process.version}`, cpus: cpus().length,
});
const load = () => loadavg().map((value) => Math.round(value * 100) / 100);

/** Appends one JSON line of a result to COMMANDER_HEAVY_LOG (and prints it), for the acceptance table. */
export async function report(result: Record<string, unknown>): Promise<void> {
  const line = JSON.stringify({ ...result, ...machine() });
  console.log(`HEAVY ${line}`);
  const log = process.env.COMMANDER_HEAVY_LOG;
  if (log) await writeFile(log, `${line}\n`, { flag: "a" });
}

interface Pair { provider: FileProvider; endpoint: Endpoint; dir: ResourcePath }
type Item = { name: string };

async function copy(from: Pair, to: Pair, items: Item[], verify: "size" | "sha256", label: string): Promise<{ state: string; ms: number; error?: unknown }> {
  // The fingerprint of each source is what its own provider says now (the runner compares it exactly before it reads).
  const fingerprints = await Promise.all(items.map(async (item) => {
    const entry = await from.provider.stat({ segments: [...from.dir.segments, { t: item.name }] }, new AbortController().signal);
    if (entry === null) throw new Error(`${label}: the source ${item.name} is missing`);
    return entryFingerprint(entry);
  }));
  const unsigned: Omit<OperationPlan, "digest"> = {
    id: "123e4567-e89b-42d3-a456-426614174301", createdAt: "2026-11-29T00:00:00.000Z", initiator: { kind: "owner" }, kind: "copy",
    sourceEndpoint: from.endpoint.id, targetEndpoint: to.endpoint.id, targetDir: { endpoint: to.endpoint.id, path: to.dir },
    items: items.map((item, index) => ({
      source: { endpoint: from.endpoint.id, path: { segments: [...from.dir.segments, { t: item.name }] } },
      target: { endpoint: to.endpoint.id, path: { segments: [...to.dir.segments, { t: item.name }] } },
      kind: "file" as const, fingerprint: fingerprints[index]!, expectTarget: "absent" as const,
    })),
    route: "relay-server", conflictPolicy: "ask", verify, totalBytes: String(fingerprints.reduce((sum, fingerprint) => sum + BigInt(fingerprint.size), 0n)),
  };
  const plan = { ...unsigned, digest: await planDigest(unsigned) };
  const store = new MemoryJobStore();
  let counter = 0;
  const runner = new JobRunner({
    store, provider: (id) => (id === from.endpoint.id ? from.provider : to.provider), now: () => new Date(),
    uuid: () => "223e4567-e89b-42d3-a456-" + String(++counter).padStart(12, "0"), retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  const started = Date.now();
  const { id } = await runner.submit(plan);
  const job = await vi.waitFor(async () => {
    const found = (await store.get(id))!;
    expect(["pending", "running"], label).not.toContain(found.state);
    return found;
  }, { timeout: 1_700_000, interval: 250 });
  return { state: job.state, ms: Date.now() - started, error: job.state === "completed" ? undefined : (job as { error?: unknown; items?: unknown }).items ?? (job as { error?: unknown }).error };
}

const names = async (provider: FileProvider, dir: ResourcePath) => {
  const found: string[] = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<FileProvider["list"]>> = await provider.list(dir, { cursor, limit: 1000 }, new AbortController().signal);
    found.push(...page.entries.map((entry) => ("t" in entry.name ? entry.name.t : "?")));
    cursor = page.cursor;
  } while (cursor !== null);
  return found.sort();
};

export interface RoundTripInput {
  label: string;
  remote: FileProvider;
  remoteEndpoint: Endpoint;
  /** An empty directory on the server, made by the caller. */
  remoteDir: ResourcePath;
  /** What the server holds besides the file after the run: temp files, unfinished uploads (empty is the criterion). */
  leftovers: () => Promise<string[]>;
  /** More facts for the report, e.g. the objects the owner's probe made (the probe's own, not the transfer's). */
  extra?: () => Promise<Record<string, unknown>>;
}

/** 1 GiB there and back: upload (verify size), download (verify size), then the SHA-256 of the file that came back equals the literal. */
export async function roundTripGiB(input: RoundTripInput): Promise<void> {
  const literal = STREAM_FIXTURE_SHA256[1024];
  expect(literal).toBe("adb6bb991f29cbc9e9257ce8e574a2534bcb36a13cddd19c835efccf2a107c92");
  const loadStart = load();
  const local = await localSide();
  try {
    const generated = Date.now();
    await writeStreamFixture(join(local.dir, "gib.bin"), 1024);
    const generateMs = Date.now() - generated;
    const info = await stat(join(local.dir, "gib.bin"));
    expect(info.size).toBe(1024 * MIB);
    const item: Item = { name: "gib.bin" };
    const localPair: Pair = { provider: local.provider, endpoint: local.endpoint, dir: local.root(local.dir) };
    const remotePair: Pair = { provider: input.remote, endpoint: input.remoteEndpoint, dir: input.remoteDir };

    const up = await copy(localPair, remotePair, [item], "size", `${input.label} upload`);
    expect(up.state, `${input.label} upload ${JSON.stringify(up.error)}`).toBe("completed");
    const remoteNames = await names(input.remote, input.remoteDir);
    const atServer = await input.leftovers();
    const extra = input.extra ? await input.extra() : {};

    const down = await copy(remotePair, { provider: local.provider, endpoint: local.endpoint, dir: local.root(local.out) }, [item], "size", `${input.label} download`);
    expect(down.state, `${input.label} download ${JSON.stringify(down.error)}`).toBe("completed");
    const hashed = Date.now();
    const sha = await sha256File(join(local.out, "gib.bin"));
    const hashMs = Date.now() - hashed;
    const localLeft = [...(await readdir(local.out)), ...(await readdir(local.dir))].sort();

    await report({
      label: input.label, kind: "gib", bytes: info.size, uploadMs: up.ms, downloadMs: down.ms, generateMs, localHashMs: hashMs,
      uploadMiBs: Math.round((info.size / MIB) / (up.ms / 1000) * 10) / 10, downloadMiBs: Math.round((info.size / MIB) / (down.ms / 1000) * 10) / 10,
      sha256: sha, ...extra, remoteNames, serverLeftovers: atServer, localNames: localLeft, loadAverageStart: loadStart, loadAverageEnd: load(),
    });
    expect(sha).toBe(literal);
    expect(remoteNames).toEqual(["gib.bin"]);
    expect(atServer).toEqual([]);
    expect(localLeft).toEqual(["gib.bin", "gib.bin"]);
  } finally { await local.close(); }
}

/** `count` files of 64 KiB (distinct content) in one copy plan: the time per file. */
export async function manyFiles(input: RoundTripInput & { count: number; verify?: "size" | "sha256" }): Promise<void> {
  const loadStart = load();
  const local = await localSide();
  try {
    const items: Item[] = [];
    for (let index = 0; index < input.count; index++) {
      const name = `f-${String(index).padStart(3, "0")}.bin`;
      const content = Buffer.alloc(64 * 1024, index % 251);
      content.writeUInt32LE(index, 0);
      await writeFile(join(local.dir, name), content);
      items.push({ name });
    }
    const done = await copy(
      { provider: local.provider, endpoint: local.endpoint, dir: local.root(local.dir) },
      { provider: input.remote, endpoint: input.remoteEndpoint, dir: input.remoteDir }, items, input.verify ?? "size", `${input.label} many`,
    );
    expect(done.state, JSON.stringify(done.error)).toBe("completed");
    const remoteNames = await names(input.remote, input.remoteDir);
    const left = await input.leftovers();
    await report({
      label: input.label, kind: "many", files: input.count, bytesEach: 64 * 1024, verify: input.verify ?? "size", totalMs: done.ms,
      msPerFile: Math.round((done.ms / input.count) * 100) / 100, remoteCount: remoteNames.length, serverLeftovers: left, loadAverageStart: loadStart, loadAverageEnd: load(),
    });
    expect(remoteNames).toHaveLength(input.count);
    expect(left).toEqual([]);
  } finally { await local.close(); }
}

/** Every file below `root` (relative path, "/" separated), recursively, minus `allowed`: what a run must not leave. */
export async function treeLeftovers(provider: FileProvider, root: ResourcePath, allowed: string[]): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: ResourcePath, prefix: string): Promise<void> => {
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<FileProvider["list"]>> = await provider.list(dir, { cursor, limit: 1000 }, new AbortController().signal);
      for (const entry of page.entries) {
        const name = "t" in entry.name ? entry.name.t : "?";
        const next = prefix === "" ? name : `${prefix}/${name}`;
        if (entry.kind === "dir") await walk({ segments: [...dir.segments, entry.name] }, next);
        else found.push(next);
      }
      cursor = page.cursor;
    } while (cursor !== null);
  };
  await walk(root, "");
  return found.filter((path) => !allowed.includes(path)).sort();
}
