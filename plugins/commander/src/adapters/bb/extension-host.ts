import { spawn as spawnLocal, type ChildProcessWithoutNullStreams } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pickBinary } from "../../core/extension/api-version.ts";
import type { ExtensionManifest } from "../../core/extension/manifest.ts";
import { cancelled, ExtensionProcess, extensionFailed, type ExtensionFailure, type HostServe } from "./extension-process.ts";

export type { HostServe } from "./extension-process.ts";

export interface ExtensionRef {
  id: string;
  version: string;
  dir: string;
  manifest: ExtensionManifest;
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
  stderrBytes: number;
}

/**
 * Requests get 30 s for reads over slow links and 1 s for cancellation cleanup.
 * Keep a warm process for 60 s between calls. Back off after successive failures
 * and stop retrying after four. Retain the latest 32 KiB of stderr per extension.
 */
export const DEFAULT_HOST_LIMITS: HostLimits = {
  requestMs: 30_000,
  cancelGraceMs: 1_000,
  idleMs: 60_000,
  restartBackoffMs: [250, 1_000, 4_000],
  crashThreshold: 4,
  stderrBytes: 32 * 1024,
};

export type SpawnFn = (
  command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv },
) => ChildProcessWithoutNullStreams;

/** Direct local fallback: the BB SDK toolchain augments env, while extensions require an exact allowlist. */
export const spawnExtensionProcess: SpawnFn = (command, args, options) =>
  spawnLocal(command, args, { ...options, windowsHide: true, stdio: "pipe" });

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
  source: "host" | "stderr";
  text: string;
}

export interface ExtensionHost {
  call(ref: ExtensionRef, method: string, params: unknown, signal: AbortSignal, opts?: CallOptions): Promise<unknown>;
  state(id: string, version: string): ExtensionProcessState;
  drain(id: string, version: string): Promise<void>;
  journal(id: string): JournalLine[];
}

interface HostDeps {
  spawn: SpawnFn;
  clock: Clock;
  nodePath: string;
  limits: HostLimits;
}

type JournalEntry = { version: string } & (
  { source: "stderr"; bytes: Buffer } | { source: "host"; text: ExtensionFailure }
);

class ExtensionJournal {
  private readonly entries: JournalEntry[] = [];
  private stderrSize = 0;

  constructor(private readonly limit: number) {}

  stderr(version: string, chunk: Buffer) {
    if (this.limit === 0 || chunk.length === 0) return;
    const bytes = Buffer.from(chunk.subarray(-this.limit));
    this.entries.push({ version, source: "stderr", bytes });
    this.stderrSize += bytes.length;
    while (this.stderrSize > this.limit) {
      const at = this.entries.findIndex((line) => line.source === "stderr");
      const oldest = this.entries[at];
      if (oldest.source !== "stderr") throw new Error("Missing stderr entry");
      const excess = this.stderrSize - this.limit;
      if (oldest.bytes.length <= excess) {
        this.entries.splice(at, 1);
        this.stderrSize -= oldest.bytes.length;
      } else {
        oldest.bytes = Buffer.from(oldest.bytes.subarray(excess));
        this.stderrSize -= excess;
      }
    }
  }

  failure(version: string, reason: ExtensionFailure) {
    if (this.entries.filter((line) => line.source === "host").length === 32) {
      this.entries.splice(this.entries.findIndex((line) => line.source === "host"), 1);
    }
    this.entries.push({ version, source: "host", text: reason });
  }

  lines(): JournalLine[] {
    const lines: JournalLine[] = [];
    let chunks: Buffer[] = [];
    let version = "";
    const flush = () => {
      if (chunks.length) lines.push({ version, source: "stderr", text: Buffer.concat(chunks).toString("utf8") });
      chunks = [];
    };
    for (const entry of this.entries) {
      if (entry.source === "host") {
        flush();
        lines.push({ ...entry });
      } else {
        if (entry.version !== version) flush();
        version = entry.version;
        chunks.push(entry.bytes);
      }
    }
    flush();
    return lines;
  }
}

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
  private backoff?: Promise<void>;
  private clearIdle?: () => void;
  private drained?: Promise<void>;
  private resolveDrain?: () => void;
  private admitted = 0;

  constructor(private readonly deps: HostDeps, private readonly journal: ExtensionJournal, private readonly version: string) {}

  async call(ref: ExtensionRef, method: string, params: unknown, signal: AbortSignal, opts: CallOptions) {
    if (this.drained) throw extensionFailed("disabled");
    this.admitted++;
    try {
      while (true) {
        if (signal.aborted) throw cancelled();
        if (this.state === "incompatible") throw extensionFailed("incompatible");
        if (this.crashes >= this.deps.limits.crashThreshold) throw extensionFailed("crashed");
        if (this.session?.stopping) {
          await waitFor(this.session.closed, signal);
          continue;
        }
        if (this.backoff) {
          await waitFor(this.backoff, signal);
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

  drain(): Promise<void> {
    if (this.drained) return this.drained;
    this.drained = new Promise((resolve) => { this.resolveDrain = resolve; });
    this.idle();
    return this.drained;
  }

  private idle() {
    this.clearIdle?.();
    if (this.admitted || this.session?.busy || this.session?.stopping) return;
    if (this.drained) {
      if (this.session) this.session.stop();
      else this.resolveDrain?.();
    } else if (this.session) {
      this.clearIdle = this.deps.clock.after(this.deps.limits.idleMs, () => this.session?.stop());
    }
  }

  private start(ref: ExtensionRef): ExtensionProcess {
    const { spawn, nodePath, clock, limits } = this.deps;
    const { entry } = ref.manifest;
    const main = entry.kind === "node" ? entry.main : pickBinary(entry, process.platform, process.arch);
    if (main === null) {
      this.failed("incompatible");
      throw extensionFailed("incompatible");
    }
    const cwd = resolve(ref.dir);
    const path = packageEntry(cwd, main);
    const env = { PATH: process.env.PATH, HOME: process.env.HOME };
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
      stderr: (chunk) => this.journal.stderr(this.version, chunk),
    });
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
    this.journal.failure(this.version, reason);
    if (reason === "incompatible") {
      this.state = "incompatible";
      return;
    }
    const { crashThreshold, restartBackoffMs } = this.deps.limits;
    const index = this.crashes++;
    this.state = reason === "timeout" || this.crashes >= crashThreshold ? "crashed" : "stopped";
    if (this.crashes >= crashThreshold || this.drained) return;
    const delay = restartBackoffMs[Math.min(index, restartBackoffMs.length - 1)] ?? 0;
    this.backoff = new Promise((resolve) => this.deps.clock.after(delay, () => {
      this.backoff = undefined;
      resolve();
    }));
  }
}

function waitFor(ready: Promise<void>, signal: AbortSignal): Promise<void> {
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
        journal = new ExtensionJournal(deps.limits.stderrBytes);
        journals.set(id, journal);
      }
      entry = new ExtensionSlot(deps, journal, version);
      byVersion.set(version, entry);
    }
    return entry;
  }

  return {
    call: (ref, method, params, signal, opts = {}) => slot(ref.id, ref.version).call(ref, method, params, signal, opts),
    state: (id, version) => versions.get(id)?.get(version)?.state ?? "stopped",
    drain: (id, version) => slot(id, version).drain(),
    journal: (id) => journals.get(id)?.lines() ?? [],
  };
}
