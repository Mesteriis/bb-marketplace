import type { DigestEntry } from "../../src/core/digest.ts";
import type {
  CopyVerification,
  SpawnArgs,
  ThreadInfo,
  TransferPorts,
  TransferState,
} from "../../src/core/transfer-ports.ts";

export interface FakeConfig {
  waitIdle: "idle" | "failed" | "timeout";
  /** The answer to the short wait that follows a stop (30 seconds). */
  settle: "idle" | "failed" | "timeout";
  verify: CopyVerification;
  children: string[];
  environmentThreads: string[];
  cascade: string[];
  digest: DigestEntry[];
  /** Port method name -> error message thrown when it is called. */
  throwOn: Record<string, string>;
}

const OLD: ThreadInfo = {
  id: "old",
  title: "t",
  busy: false,
  failed: false,
  projectId: "p",
  environmentId: "e",
  providerId: "codex",
  model: "m",
  parentThreadId: "par",
  sectionId: "sec",
  hostId: "h-old",
  storageRoot: "/s/old",
};

const NEW: ThreadInfo = {
  ...OLD,
  id: "new",
  title: "t (продолжение)",
  parentThreadId: "par",
  hostId: "h-new",
  storageRoot: "/s/new",
};

export interface Fakes {
  ports: TransferPorts;
  calls: string[];
  store: Map<string, TransferState>;
  files: Set<string>;
  written: Map<string, string>;
  spawned: SpawnArgs[];
  prompts: string[];
  threads: Record<string, ThreadInfo>;
  cfg: FakeConfig;
  clock: { now: number };
}

export function createFakes(
  shared: { store?: Map<string, TransferState>; files?: Set<string>; clock?: { now: number } } = {},
  overrides: Partial<FakeConfig> = {},
): Fakes {
  const calls: string[] = [];
  const store = shared.store ?? new Map<string, TransferState>();
  const files = shared.files ?? new Set<string>();
  const clock = shared.clock ?? { now: 1000 };
  const written = new Map<string, string>();
  const spawned: SpawnArgs[] = [];
  const prompts: string[] = [];
  const threads: Record<string, ThreadInfo> = { old: { ...OLD }, new: { ...NEW } };
  const cfg: FakeConfig = {
    waitIdle: "idle",
    settle: "idle",
    verify: { ok: true, problems: [], skipped: [] },
    children: [],
    environmentThreads: ["old", "new"],
    cascade: ["old"],
    digest: [],
    throwOn: {},
    ...overrides,
  };

  async function call<T>(name: string, entry: string, result: () => T): Promise<T> {
    calls.push(entry);
    const message = cfg.throwOn[name];
    if (message !== undefined) throw new Error(message);
    return result();
  }

  const ports: TransferPorts = {
    threads: {
      get: (id) => call("get", `get:${id}`, () => {
        const info = threads[id];
        if (info === undefined) throw new Error(`no thread ${id}`);
        return { ...info };
      }),
      sendPrompt: (id, text) => call("sendPrompt", `sendPrompt:${id}`, () => void prompts.push(text)),
      waitIdle: (id, timeoutMs) => call("waitIdle", `waitIdle:${id}:${timeoutMs}`, () => (timeoutMs === 30_000 ? cfg.settle : cfg.waitIdle)),
      stop: (id) => call("stop", `stop:${id}`, () => undefined),
      spawn: (args) =>
        call("spawn", "spawn", () => {
          spawned.push(args);
          return { threadId: "new" };
        }),
      children: (id) => call("children", `children:${id}`, () => [...cfg.children]),
      reparent: (child, parent) => call("reparent", `reparent:${child}->${parent}`, () => undefined),
      environmentThreads: (env) =>
        call("environmentThreads", `environmentThreads:${env}`, () => [...cfg.environmentThreads]),
      archiveCascade: (id) => call("archiveCascade", `archiveCascade:${id}`, () => [...cfg.cascade]),
      archive: (id) => call("archive", `archive:${id}`, () => undefined),
      digestEntries: (id) => call("digestEntries", `digestEntries:${id}`, () => [...cfg.digest]),
    },
    files: {
      exists: (host, path) => call("exists", `exists:${host}:${path}`, () => files.has(path)),
      writeText: (host, path, text) =>
        call("writeText", `write:${host}:${path}`, () => {
          written.set(path, text);
          files.add(path);
        }),
      verifyCopies: (host, manifest, oldRoot, newRoot) =>
        call("verifyCopies", `verifyCopies:${host}:${manifest}:${oldRoot}:${newRoot}`, () => cfg.verify),
    },
    store: {
      load: async (id) => {
        const state = store.get(id);
        return state === undefined ? null : { ...state };
      },
      save: async (state) => {
        store.set(state.threadId, { ...state });
      },
    },
    now: () => clock.now,
    autoArchive: true,
  };

  return { ports, calls, store, files, written, spawned, prompts, threads, cfg, clock };
}
