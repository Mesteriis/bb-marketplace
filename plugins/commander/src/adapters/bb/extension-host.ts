import { spawn as spawnLocal, type ChildProcessWithoutNullStreams } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import * as processSdk from "@get-bb/plugin-sdk/process";
import { pickBinary } from "../../core/extension/api-version.ts";
import type { ExtensionManifest } from "../../core/extension/manifest.ts";
import { cancelled, ExtensionProcess, extensionFailed, type ExtensionFailure, type HostServe } from "./extension-process.ts";

export type { HostServe } from "./extension-process.ts";

export interface ExtensionRef {
  providerRevision?: string;
  id: string;
  version: string;
  dir: string;
  manifest: ExtensionManifest;
  verifyBeforeSpawn?(): void;
}

export interface Clock {
  /** Schedule an asynchronous callback and return a function that cancels it. */
  after(ms: number, run: () => void): () => void;
}

export interface HostLimits {
  requestMs: number;
  cancelGraceMs: number;
  idleMs: number;
  restartBackoffMs: number[];
  crashThreshold: number;
  journalBytes: number;
}

/**
 * Requests get 30 s for reads over slow links and 1 s for cancellation cleanup.
 * Keep a warm process for 60 s between calls. Back off after successive failures
 * and stop retrying after four. Retain the latest 32 KiB of stdout and stderr per extension.
 */
export const DEFAULT_HOST_LIMITS: HostLimits = {
  requestMs: 30_000,
  cancelGraceMs: 1_000,
  idleMs: 60_000,
  restartBackoffMs: [250, 1_000, 4_000],
  crashThreshold: 4,
  journalBytes: 32 * 1024,
};

/** A POSIX spawn must make the child a process-group leader. */
export type SpawnFn = (
  command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv },
) => ChildProcessWithoutNullStreams;

/** Commander owns the child's environment and the lifetime of its POSIX process group. */
export const spawnExtensionProcess: SpawnFn = (command, args, options) =>
  spawnLocal(command, args, { ...options, detached: process.platform !== "win32", windowsHide: true, stdio: ["pipe", "pipe", "pipe", "pipe"] });

interface Toolchain {
  environment?(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
  node?(): string;
}

/** Select paths through BB without copying any other toolchain environment entries. */
export function resolveExtensionToolchain(
  toolchain: Toolchain | undefined = processSdk.experimental_hostToolchain,
  fallback: Pick<NodeJS.Process, "env" | "execPath"> = process,
): { path: string | undefined; nodePath: string } {
  let path: string | undefined;
  let nodePath: string | undefined;
  try { path = toolchain?.environment?.({}).PATH; }
  catch { /* The server's own PATH is still available. */ }
  try { nodePath = toolchain?.node?.(); }
  catch { /* The server's own Node executable is still available. */ }
  return { path: path || fallback.env.PATH, nodePath: nodePath || fallback.execPath };
}

export const extensionClock: Clock = {
  after(ms, run) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

export interface CallOptions {
  onData?(chunk: Uint8Array): void;
  serve?: HostServe;
}

export type ExtensionProcessState = "stopped" | "starting" | "ready" | "crashed" | "incompatible";

export interface JournalLine {
  version: string;
  source: "host" | "stdout" | "stderr";
  text: string;
}

export interface ExtensionHost {
  call(ref: ExtensionRef, method: string, params: unknown, signal: AbortSignal, opts?: CallOptions): Promise<unknown>;
  state(id: string, version: string): ExtensionProcessState;
  /** Keep a version warm while a document or a multi-call job is open. */
  retain(id: string, version: string, warning?: { callRevision: string }): () => void;
  drain(id: string, version: string): Promise<void>;
  /** Allow a drained or crashed version to start again once its old process has closed. */
  reset(id: string, version: string): boolean;
  shutdown(): Promise<void>;
  journal(id: string): JournalLine[];
}

interface HostDeps {
  spawn: SpawnFn;
  clock: Clock;
  nodePath: string;
  path?: string | undefined;
  limits: HostLimits;
}

type JournalEntry = { version: string } & (
  { source: "stdout" | "stderr"; bytes: Buffer } | { source: "host"; text: string }
);

class ExtensionJournal {
  private readonly entries: JournalEntry[] = [];
  private outputSize = 0;

  constructor(private readonly limit: number) {}

  output(version: string, source: "stdout" | "stderr", text: string) {
    if (this.limit === 0 || text.length === 0) return;
    const encoded = Buffer.from(text);
    const bytes = utf8Suffix(encoded, Math.max(0, encoded.length - this.limit));
    if (bytes.length === 0) return;
    this.entries.push({ version, source, bytes });
    this.outputSize += bytes.length;
    while (this.outputSize > this.limit) {
      const at = this.entries.findIndex((line) => line.source !== "host");
      const oldest = this.entries[at];
      if (oldest.source === "host") throw new Error("Missing process output entry");
      const excess = this.outputSize - this.limit;
      if (oldest.bytes.length <= excess) {
        this.entries.splice(at, 1);
        this.outputSize -= oldest.bytes.length;
      } else {
        const remaining = utf8Suffix(oldest.bytes, excess);
        this.outputSize -= oldest.bytes.length - remaining.length;
        if (remaining.length) oldest.bytes = remaining;
        else this.entries.splice(at, 1);
      }
    }
  }

  note(version: string, text: string) {
    if (this.entries.filter((line) => line.source === "host").length === 32) {
      this.entries.splice(this.entries.findIndex((line) => line.source === "host"), 1);
    }
    this.entries.push({ version, source: "host", text });
  }

  lines(): JournalLine[] {
    const lines: JournalLine[] = [];
    let chunks: Buffer[] = [];
    let version = "";
    let source: "stdout" | "stderr" = "stderr";
    const flush = () => {
      if (chunks.length) lines.push({ version, source, text: Buffer.concat(chunks).toString("utf8") });
      chunks = [];
    };
    for (const entry of this.entries) {
      if (entry.source === "host") {
        flush();
        lines.push({ ...entry });
      } else {
        if (entry.version !== version || entry.source !== source) flush();
        source = entry.source;
        version = entry.version;
        chunks.push(entry.bytes);
      }
    }
    flush();
    return lines;
  }
}

/** The ring drops whole scalars when a byte limit falls inside a UTF-8 sequence. */
function utf8Suffix(bytes: Buffer, from: number): Buffer {
  while (from < bytes.length && (bytes[from] & 0xc0) === 0x80) from++;
  return Buffer.from(bytes.subarray(from));
}

const CALL_LEASE_WARNING_MS = 10 * 60_000;

function packageEntry(dir: string, entry: string): string {
  try {
    const normalized = entry.replaceAll("\\", "/");
    if (isAbsolute(normalized) || normalized.includes(":") || normalized.split("/").includes("..")) {
      throw extensionFailed("modified");
    }
    const file = resolve(dir, normalized);
    const actual = relative(realpathSync(dir), realpathSync(file));
    if (!actual || actual === ".." || actual.startsWith(".." + sep) || isAbsolute(actual)) {
      throw extensionFailed("modified");
    }
    return file;
  } catch {
    throw extensionFailed("modified");
  }
}

/** A slot owns the lifetime of one id/version and retains its terminal refusals after exit. */
class ExtensionSlot {
  state: ExtensionProcessState = "stopped";
  private session?: ExtensionProcess;
  private crashes = 0;
  private backoff?: { ready: Promise<void>; clear(): void };
  private closed = false;
  private clearIdle?: () => void;
  private drained?: Promise<void>;
  private resolveDrain?: () => void;
  private admitted = 0;
  private retained = 0;
  private readonly leaseWarnings = new Set<() => void>();

  constructor(private readonly deps: HostDeps, private readonly journal: ExtensionJournal, private readonly version: string) {}

  async call(ref: ExtensionRef, method: string, params: unknown, signal: AbortSignal, opts: CallOptions, shutdown: AbortSignal) {
    if (this.drained) throw extensionFailed("disabled");
    this.admitted++;
    try {
      while (true) {
        if (signal.aborted || shutdown.aborted) throw cancelled();
        if (this.state === "incompatible") throw extensionFailed("incompatible");
        if (this.crashes >= this.deps.limits.crashThreshold) throw extensionFailed("crashed");
        if (this.session?.stopping) {
          await waitFor(this.session.closed, AbortSignal.any([signal, shutdown]));
          continue;
        }
        if (this.backoff) {
          await waitFor(this.backoff.ready, AbortSignal.any([signal, shutdown]));
          continue;
        }
        this.clearIdle?.();
        const current = this.session;
        const session = current ?? this.start(ref);
        const result = session.call(method, params, signal, opts);
        if (!current) session.start();
        return await result;
      }
    } finally {
      this.admitted--;
      this.idle();
    }
  }

  retain(warning?: { callRevision: string }): () => void {
    this.retained++;
    this.clearIdle?.();
    let released = false;
    const cancelWarning = warning && this.deps.clock.after(CALL_LEASE_WARNING_MS, () => {
      if (cancelWarning) this.leaseWarnings.delete(cancelWarning);
      if (!released && !this.closed) this.journal.note(this.version, `call lease exceeds 10 minutes: ${warning.callRevision}`);
    });
    if (cancelWarning) this.leaseWarnings.add(cancelWarning);
    return () => {
      if (released) return;
      released = true;
      if (cancelWarning && this.leaseWarnings.delete(cancelWarning)) cancelWarning();
      this.retained--;
      this.idle();
    };
  }

  drain(): Promise<void> {
    if (this.drained) return this.drained;
    this.drained = new Promise((resolve) => { this.resolveDrain = resolve; });
    this.idle();
    return this.drained;
  }

  reset(): boolean {
    if (this.closed || this.session || this.admitted) return false;
    this.backoff?.clear();
    this.crashes = 0;
    this.drained = undefined;
    this.resolveDrain = undefined;
    this.state = "stopped";
    return true;
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    for (const cancel of this.leaseWarnings) cancel();
    this.leaseWarnings.clear();
    this.clearIdle?.();
    this.backoff?.clear();
    const session = this.session;
    session?.shutdown();
    await session?.closed;
    this.state = "stopped";
    this.idle();
  }

  private idle() {
    this.clearIdle?.();
    if (this.admitted || this.session?.busy || this.session?.stopping) return;
    if (this.drained) {
      if (this.session) this.session.stop();
      else this.resolveDrain?.();
    } else if (this.session && !this.closed && !this.retained) {
      this.clearIdle = this.deps.clock.after(this.deps.limits.idleMs, () => this.session?.stop());
    }
  }

  private start(ref: ExtensionRef): ExtensionProcess {
    ref.verifyBeforeSpawn?.();
    const { spawn, nodePath, clock, limits } = this.deps;
    const { entry } = ref.manifest;
    const main = entry.kind === "node" ? entry.main : pickBinary(entry, process.platform, process.arch);
    if (main === null) {
      this.failed("incompatible");
      throw extensionFailed("incompatible");
    }
    const cwd = resolve(ref.dir);
    const path = packageEntry(cwd, main);
    const env = { PATH: this.deps.path ?? process.env.PATH, HOME: process.env.HOME };
    let child: ChildProcessWithoutNullStreams;
    try {
      child = entry.kind === "node" ? spawn(nodePath, [path], { cwd, env }) : spawn(path, [], { cwd, env });
    } catch {
      this.failed("crashed");
      throw extensionFailed("crashed");
    }
    const session = new ExtensionProcess(child, clock, limits, {
      ready: () => { this.state = "ready"; },
      success: () => { this.crashes = 0; },
      idle: () => this.idle(),
      failed: (reason) => this.failed(reason),
      note: (text) => this.journal.note(this.version, text),
      output: (source, chunk) => this.journal.output(this.version, source, chunk),
    }, ref.providerRevision);
    this.session = session;
    this.state = "starting";
    void session.closed.then(() => {
      this.session = undefined;
      if (this.state === "starting" || this.state === "ready" || this.drained) this.state = "stopped";
      this.idle();
    });
    return session;
  }

  private failed(reason: ExtensionFailure) {
    this.journal.note(this.version, reason);
    if (reason === "incompatible") {
      this.state = "incompatible";
      return;
    }
    const { crashThreshold, restartBackoffMs } = this.deps.limits;
    const index = this.crashes++;
    this.state = reason === "timeout" || this.crashes >= crashThreshold ? "crashed" : "stopped";
    if (this.crashes >= crashThreshold || this.drained || this.closed) return;
    const delay = restartBackoffMs[Math.min(index, restartBackoffMs.length - 1)] ?? 0;
    let clear: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      const expire = () => {
        this.backoff = undefined;
        resolve();
      };
      const cancelTimer = this.deps.clock.after(delay, expire);
      clear = () => {
        cancelTimer();
        expire();
      };
    });
    this.backoff = { ready, clear };
  }
}

function waitFor(ready: Promise<void>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(cancelled());
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(cancelled());
    };
    signal.addEventListener("abort", abort, { once: true });
    void ready.then(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    });
  });
}

export function createExtensionHost(deps: HostDeps): ExtensionHost {
  const versions = new Map<string, Map<string, ExtensionSlot>>();
  const journals = new Map<string, ExtensionJournal>();
  const shutdown = new AbortController();
  let closing: Promise<void> | undefined;
  function slot(id: string, version: string): ExtensionSlot {
    let byVersion = versions.get(id);
    if (!byVersion) {
      byVersion = new Map();
      versions.set(id, byVersion);
    }
    let entry = byVersion.get(version);
    if (!entry) {
      let journal = journals.get(id);
      if (!journal) {
        journal = new ExtensionJournal(deps.limits.journalBytes);
        journals.set(id, journal);
      }
      entry = new ExtensionSlot(deps, journal, version);
      byVersion.set(version, entry);
    }
    return entry;
  }

  return {
    call: (ref, method, params, signal, opts = {}) => closing
      ? Promise.reject(extensionFailed("disabled"))
      : slot(ref.id, ref.version).call(ref, method, params, signal, opts, shutdown.signal),
    state: (id, version) => versions.get(id)?.get(version)?.state ?? "stopped",
    retain: (id, version, warning) => {
      if (closing) throw extensionFailed("disabled");
      return slot(id, version).retain(warning);
    },
    drain: (id, version) => closing ?? slot(id, version).drain(),
    reset: (id, version) => !closing && (versions.get(id)?.get(version)?.reset() ?? true),
    shutdown() {
      closing ??= Promise.resolve().then(async () => {
        shutdown.abort();
        const slots = [...versions.values()].flatMap((group) => [...group.values()]);
        await Promise.all(slots.map((entry) => entry.shutdown()));
      });
      return closing;
    },
    journal: (id) => journals.get(id)?.lines() ?? [],
  };
}
