// Makosh Pepel — shows what loads the Mac and which BB thread causes it,
// keeps a subthread limit in step with the load (src/adapters/bb/limiter.ts;
// the host's built-in limit is only read as the ceiling and released to `auto` once),
// and removes what the user ticks in a cleanup plan
// (src/adapters/bb/cleanup-service.ts). The sampler and history below are
// Hotspot's.
//
// A background service samples heat, CPU, memory and the busiest threads on a timer
// and stores every sample in the plugin's SQLite database. Each sample also
// feeds the episode detector (lib/episodes.ts), which opens, extends and
// closes stored hot episodes and ranks their culprit threads. While a BB
// window is visible and holds the watch lease, the same service also takes a
// live reading every couple of seconds and pushes it to the footer and page;
// live readings are never stored and never reach the detector. The sampler reads
// the server's own machine: `ps`, `notifyutil`, `vm_stat`, `sysctl` and `os`,
// never a remote host.
// Sampling only reads. The one thing that signals a process is the user's own
// "kill this thread's processes" (lib/kill.ts), from the footer popover or
// `bb makosh-pepel kill`; it is never offered to agents, and neither is stopping a
// thread's turn. The other thing the user can start is the OS's own process
// monitor (lib/monitor.ts), which opens on this machine, not the viewer's.
import { randomUUID } from "node:crypto";
import os from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { PluginCliError, cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  type KillPlanView,
  type KillResultView,
  type Range,
  RECENT_BUCKETS,
  RECENT_MS,
  rpcContract,
  threadIdSchema,
} from "./lib/contract";
import {
  type KillPlan,
  type KillRow,
  type PlanContext,
  type Signal,
  applyKill,
  checkInteractiveCaller,
  narrowPlan,
  planKill,
  readKillRows,
} from "./lib/kill";
import { readPepel, releasePepel } from "./lib/pepel";
import { type MonitorRunner, findMonitor, openMonitor, systemMonitorRunner } from "./lib/monitor";
import { displayCommand } from "./lib/proc-name";
import { readProcesses, systemProcessSource } from "./lib/procs";
import { type DetectorState, type Episode, restoreState, step } from "./lib/episodes";
import {
  bucketSamples,
  clampText,
  describeEpisode,
  describeKillPlan,
  describeKillResult,
  describeSample,
  describeWindow,
  formatWhen,
  parseWhen,
  summarizeWindow,
} from "./lib/report";
import {
  EPISODE_OPENED,
  type EpisodeOpenedSignal,
  LIMIT_CHANGED,
  LIMIT_STUCK,
  type LimitStuckSignal,
  LIVE,
  type LiveSignal,
  RUNNING_CHANGED,
  type RunningChangedSignal,
  SAMPLED,
} from "./lib/signals";
import { TOP_THREADS, type TakeReading, createSampler, startupDelay } from "./lib/sample";
import type { EpisodeView, Sample, SampleView } from "./lib/schemas";
import {
  createThreadDirectory,
  idsToResolve,
  isNotFound,
  named,
  viewEpisode,
  viewSample,
} from "./lib/threads";
import { DAY_MS, MIGRATIONS, createStore } from "./lib/store";
import { isIdleThread } from "./src/core/cleanup-plan";
import { describeLimit } from "./src/core/limit-text";
import { createCleanupService } from "./src/adapters/bb/cleanup-service";
import { describeCleanup } from "./src/adapters/bb/cleanup-text";
import { createStorageSource, createTerminalsSource } from "./src/adapters/bb/cleanup/bb-resources";
import { createDockerSources } from "./src/adapters/bb/cleanup/docker";
import { type MemoryFree, createMemoryFree } from "./src/adapters/bb/cleanup/memory";
import type { CleanupSource, IdleThread } from "./src/adapters/bb/cleanup/source";
import { createProcessesSource, createRuntimesSource } from "./src/adapters/bb/cleanup/threads";
import { type LimitCli, createLimitCli } from "./src/adapters/bb/limit-cli";
import { createLimitStore } from "./src/adapters/bb/limit-store";
import { type LimitStatus, LimitRefused, createLimiter } from "./src/adapters/bb/limiter";
import { createAdmissionGate, DEFAULT_TIMEOUT_MS, withTimeout } from "./src/adapters/bb/admission-gate";
import { registerAgentInstructions } from "./src/adapters/bb/agent-instructions";
import { createFamilies } from "./src/adapters/bb/families";
import { createPriorityStore } from "./src/adapters/bb/priority-store";
import { createThreadParents } from "./src/adapters/bb/thread-parents";
import { createWaiting } from "./src/adapters/bb/waiting";
import { createDispatchHandler, createRecheck, splitRunning } from "./src/adapters/bb/dispatch-wiring";
import { type RunCommand, bbEnv, createSystemRun, resolveBb, resolveTool } from "./src/adapters/bb/run-command";
import { type StackSampler, createStackSampler } from "./src/adapters/bb/stack-sampler";
import { THREAD_PAGE, type UsageSources, createUsageService } from "./src/adapters/bb/usage-service";
import { createUsageStore } from "./src/adapters/bb/usage-store";
import { parseJson } from "./src/adapters/bb/cleanup/source";
import { parsePluginList } from "./src/core/usage-plugins";
import { stackMarkdown } from "./src/core/usage-stacks-text";
import { stamp, usageMarkdown } from "./src/core/usage-text";

const TITLE_TTL_MS = 10 * 60_000;
/** Consecutive hot samples that open an episode, and normal ones that close it. */
const OPEN_AFTER = 3;
const CLOSE_AFTER = 3;
/** Missed intervals after which the next sample starts over. */
const GAP_INTERVALS = 3;
/** Where earlier builds kept the detector state, before it moved into SQLite. */
const LEGACY_DETECTOR_KEY = "detector";
/** Window and bucket count per timeline range: 5-minute and 30-minute buckets. */
const RANGE_SPECS: Record<Range, { spanMs: number; buckets: number }> = {
  "24h": { spanMs: DAY_MS, buckets: 288 },
  "7d": { spanMs: 7 * DAY_MS, buckets: 336 },
};
const TIMELINE_EPISODE_LIMIT = 200;
/** Culprits the page lists per episode. */
const CULPRITS_SHOWN = 10;
/** Output ceilings for the agent tool and the CLI (characters). */
const TOOL_MAX_CHARS = 8_000;
const CLI_MAX_CHARS = 32_000;
const WHEN_HELP =
  "`90m`, `3h`, `2d`, `1w` back from now; `15:00` for the most recent 15:00 (server-local); or an ISO date/time";

/** How often a live reading is taken while someone is looking. */
const LIVE_INTERVAL_MS = 2_000;
/**
 * How long one heartbeat from a visible window keeps live readings going.
 * Windows renew at a quarter of this (hooks/use-status.ts), so three lost
 * heartbeats in a row still keep the readings going.
 */
const WATCH_LEASE_MS = 20_000;
/** A reading younger than this answers "now" without running `ps` again. */
const FRESH_MS = 5_000;

/**
 * Resolves when `ms` elapses or `signal` aborts, whichever comes first.
 * `onWake`, if given, receives a function that ends the sleep early.
 */
function sleep(ms: number, signal: AbortSignal, onWake?: (wake: () => void) => void): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
    onWake?.(done);
  });
}

/** How long a kill plan can be applied after it is shown. */
const PLAN_TTL_MS = 2 * 60_000;
const MAX_PLANS = 20;
/** Thread statuses in which a turn is running and can be stopped. */
const RUNNING = new Set(["active", "starting"]);

/** Resolves after `ms`. */
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Milliseconds on a clock that never jumps. Everything the service schedules
 * (samples, live ticks, the lease) runs on it; the wall clock only stamps
 * samples.
 */
const monotonic = () => performance.now();

/** What tests may inject into createHotspot. */
export interface HotspotDeps {
  takeReading?: TakeReading;
  liveIntervalMs?: number;
  watchLeaseMs?: number;
  /** The process table and signals the kill action uses. */
  kill?: {
    readRows: () => Promise<KillRow[]>;
    signal: (pid: number, signal: Signal) => void;
    sleep?: (ms: number) => Promise<void>;
    /** The plugin server's pid; its ancestors are BB. */
    selfPid?: number;
  };
  /** How the OS process monitor is found and opened. */
  monitor?: MonitorRunner;
  readPepel?: typeof readPepel;
  releasePepel?: typeof releasePepel;
  /**
   * Runs `bb`, `docker` and `pepel`. Without it (every test) nothing outside
   * the process is started: the subthread limit reads as unavailable.
   */
  run?: RunCommand;
  /** How long BB's running-thread list may take before the dispatch gate and the limit status give up; default 3 s. */
  listRunningTimeoutMs?: number;
  /** The host's subthread limit; defaults to `bb concurrency-limit` through `run`. */
  limitCli?: LimitCli;
  /** Five-minute load average per core. */
  load5?: () => number;
  /** What a cleanup can remove; defaults to the real sources when `run` is given, and to none without it. */
  cleanupSources?: readonly CleanupSource[];
  memoryFree?: MemoryFree;
  /**
   * The usage summary's readers. Without `run` (every test) BB's processes
   * and plugin counters read as absent and stack samples are refused.
   */
  usage?: Partial<Pick<UsageSources, "readProcesses" | "readPlugins">> & {
    stacks?: StackSampler | null;
    dir?: string;
    now?: () => number;
  };
}

/** A process and its ancestors in `rows`: the chain that is running Hotspot. */
function ancestry(rows: readonly KillRow[], pid: number): Set<number> {
  const byPid = new Map(rows.map((row) => [row.pid, row] as const));
  const chain = new Set<number>([pid]);
  for (let row = byPid.get(pid); row !== undefined && row.ppid > 0 && !chain.has(row.ppid); row = byPid.get(row.ppid)) {
    chain.add(row.ppid);
  }
  return chain;
}

/** BB's entry point: the plugin with its real sampler. */
export default function plugin(bb: BbPluginApi): Promise<void> {
  const env = bbEnv(process.env, { url: bb.server.loopbackBaseUrl, dataDir: bb.server.experimental_dataDir });
  return createHotspot(bb, { run: createSystemRun(env) });
}

/** The plugin, with the sampler injectable so tests can control its timing. */
export async function createHotspot(bb: BbPluginApi, deps: HotspotDeps = {}): Promise<void> {
  const settings = bb.settings.define({
    sampleIntervalSeconds: {
      type: "number",
      label: "Sample interval (seconds)",
      experimental_schema: z.number().int().min(15).max(3600),
      default: 60,
    },
    retentionDays: {
      type: "number",
      label: "Keep history for (days)",
      experimental_schema: z.number().int().min(1).max(30),
      default: 7,
    },
    cpuThreshold: {
      type: "number",
      label: "CPU threshold (% of all cores)",
      experimental_schema: z.number().min(10).max(100),
      default: 80,
    },
    toast: {
      type: "boolean",
      label: "Show a toast when an episode starts",
      default: true,
    },
    autoLimit: {
      type: "boolean",
      label: "Move the subthread limit with the load",
      default: true,
    },
    limitMin: {
      type: "number",
      label: "Lowest thread limit the rule may set",
      experimental_schema: z.number().int().min(0).max(64),
      default: 2,
    },
    limitMax: {
      type: "number",
      label: "Highest thread limit the rule may set",
      experimental_schema: z.number().int().min(1).max(64),
      default: 12,
    },
    foreignSharePercent: {
      type: "number",
      label: "Do not lower the limit for load when BB causes less than this % of the CPU use",
      experimental_schema: z.number().min(0).max(100),
      default: 30,
    },
    limitHostId: {
      type: "string",
      label: "Host whose running subthreads the limit counts and whose built-in limit is the ceiling (only needed with several hosts)",
      default: "",
    },
    idleMinutes: {
      type: "number",
      label: "A thread counts as idle for cleanup after this many minutes without activity",
      experimental_schema: z.number().int().min(5).max(1440),
      default: 60,
    },
    dockerUnusedDays: {
      type: "number",
      label: "Cleanup keeps Docker build cache used within this many days (0 removes all unused)",
      experimental_schema: z.number().int().min(0).max(365),
      default: 7,
    },
    allowKill: {
      type: "boolean",
      label: "Offer \"Kill processes\" for a thread (footer popover and bb makosh-pepel kill)",
      default: true,
    },
    agentInstructions: {
      type: "boolean",
      label: "Tell agents about the subthread limit and Makosh Pepel's tools",
      default: true,
    },
  });

  const db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);
  const store = createStore(db);
  const limitStore = createLimitStore(db);

  // Titles and existence are looked up when shown, never stored, so every
  // surface names threads the same way (lib/threads.ts).
  const directory = createThreadDirectory(
    async (threadId) => {
      try {
        const thread = await bb.sdk.threads.get({ threadId });
        return { title: thread.title ?? thread.titleFallback ?? null };
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    { ttlMs: TITLE_TTL_MS },
  );

  async function viewEpisodes(episodes: Episode[], limit: number): Promise<EpisodeView[]> {
    const known = await directory.resolve(episodes.flatMap((episode) => idsToResolve(episode.culprits, limit)));
    return episodes.map((episode) => viewEpisode(episode, known, limit));
  }

  async function view(sample: Sample): Promise<SampleView> {
    const known = await directory.resolve(idsToResolve(sample.threads, TOP_THREADS));
    return viewSample(sample, known, TOP_THREADS);
  }

  /** The last live reading, kept in memory only, and when it and the last stored sample were taken (monotonic). */
  let lastLive: Sample | null = null;
  let lastLiveTick = Number.NEGATIVE_INFINITY;
  let lastStoredTick = Number.NEGATIVE_INFINITY;

  /**
   * The newest reading: the last live one unless a sample was stored after
   * it. Ordered by when they were taken, not by their wall-clock stamps.
   */
  function latestSample(): Sample | null {
    return lastLive !== null && lastLiveTick >= lastStoredTick ? lastLive : store.latest();
  }

  async function viewLatest(): Promise<SampleView | null> {
    const latest = latestSample();
    return latest === null ? null : view(latest);
  }

  let processErrorLogged = false;
  let memoryErrorLogged = false;
  const sampler = deps.takeReading ?? createSampler({
    // Logged once per load: a missing `ps` fails every sample the same way.
    onProcessError(error) {
      if (processErrorLogged) return;
      processErrorLogged = true;
      bb.log.warn(`ps failed; recording CPU without threads: ${error instanceof Error ? error.message : String(error)}`);
    },
    onMemoryError(error) {
      if (memoryErrorLogged) return;
      memoryErrorLogged = true;
      bb.log.warn(`memory read failed; recording without memory: ${error instanceof Error ? error.message : String(error)}`);
    },
  });

  // The detector's state lives in SQLite beside the episodes and is written
  // in the same transaction. Builds before that kept it in KV: read it from
  // there once, then drop the key.
  const legacy = await bb.storage.kv.get<unknown>(LEGACY_DETECTOR_KEY);
  let detector: DetectorState = restoreState(store.detectorState() ?? legacy);
  if (legacy !== null && legacy !== undefined) {
    store.saveDetectorState(detector);
    await bb.storage.kv.delete(LEGACY_DETECTOR_KEY);
  }
  const strays = store.closeStrayEpisodes(detector.open?.id ?? null);
  if (strays > 0) bb.log.info(`closed ${strays} episode(s) the detector no longer tracks`);

  // The loop and an on-demand "now" share the sampler's windows, so one
  // reading runs at a time.
  let reading: Promise<unknown> = Promise.resolve();
  function takeReading(...args: Parameters<TakeReading>): ReturnType<TakeReading> {
    const next = reading.then(() => sampler(...args));
    reading = next.catch(() => undefined);
    return next;
  }

  const liveIntervalMs = deps.liveIntervalMs ?? LIVE_INTERVAL_MS;
  const watchLeaseMs = deps.watchLeaseMs ?? WATCH_LEASE_MS;
  /** Live readings run until this time (monotonic); each `watch` call pushes it out. */
  let watchedUntil = Number.NEGATIVE_INFINITY;
  let lastHeartbeat = Number.NEGATIVE_INFINITY;
  /** Why the heartbeat that started the current run of live readings was sent. */
  let startReason = "unknown";
  const watched = () => monotonic() < watchedUntil;
  /** Ends the sampler's current sleep; a no-op while it is reading. */
  let wakeSampler: () => void = () => undefined;

  // A thread starting or ending a turn changes whether the popover offers
  // Stop turn. Only threads the popover can be showing are announced.
  function announceRunning(threadId: string, running: boolean): void {
    if (!(latestSample()?.threads.some((entry) => entry.threadId === threadId) ?? false)) return;
    const payload: RunningChangedSignal = { threadId, running };
    bb.realtime.publish(RUNNING_CHANGED, payload);
  }
  // Any thread starting or ending a turn changes how many places under the
  // limit are taken, whether or not the popover lists that thread.
  function turnChanged(threadId: string, running: boolean): void {
    announceRunning(threadId, running);
    bb.realtime.publish(LIMIT_CHANGED, null);
  }
  bb.events.on("thread.active", ({ thread }) => turnChanged(thread.id, true));
  bb.events.on("thread.idle", ({ thread }) => turnChanged(thread.id, false));
  bb.events.on("thread.failed", ({ thread }) => turnChanged(thread.id, false));

  /**
   * A fresh-enough reading for "now": the last one, or a new one that peeks
   * at the live window, so the footer's next reading still covers its full
   * interval.
   */
  async function readNow(): Promise<Sample | null> {
    if (lastLive !== null && monotonic() - lastLiveTick < FRESH_MS) return lastLive;
    try {
      lastLive = (await takeReading(Date.now(), { store: false, peek: true })).live;
      lastLiveTick = monotonic();
    } catch (error) {
      bb.log.warn(`reading failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return latestSample();
  }

  async function record(sample: Sample): Promise<void> {
    const { sampleIntervalSeconds, cpuThreshold } = await settings.get();
    const result = step(detector, sample, {
      cpuThreshold,
      openAfter: OPEN_AFTER,
      closeAfter: CLOSE_AFTER,
      intervalMs: sampleIntervalSeconds * 1_000,
      gapIntervals: GAP_INTERVALS,
    });
    const { closed, open, state } = store.commitStep({
      sample,
      closed: result.closed,
      updated: result.updated,
      state: result.state,
    });
    detector = state;
    if (closed !== null) {
      bb.log.info(`episode ${closed.id} closed after ${closed.samples} hot samples`);
    }
    if (result.opened !== null && open !== null) await announce(open);
    bb.realtime.publish(SAMPLED, {
      at: sample.at,
      thermal: sample.thermal,
      cpu: sample.cpu,
      mem: sample.memory?.percent ?? null,
      hot: open !== null,
    });
    // Not awaited: the limiter shells out to `bb`, and the sampler must not wait on it.
    void limiter.onSample(sample);
  }

  // The server has no toast API, so it publishes the opening and every open
  // app window raises the toast itself (app.tsx, HotspotToaster).
  async function announce(episode: Episode): Promise<void> {
    const [view] = await viewEpisodes([episode], 1);
    const top = view.culprits[0] ?? null;
    bb.log.info(
      `episode ${episode.id} opened; top thread ${top === null ? "none" : top.threadId}`,
    );
    if (episode.id === null || !(await settings.get()).toast) return;
    const signal: EpisodeOpenedSignal = {
      id: episode.id,
      startAt: episode.startAt,
      peakThermal: episode.peakThermal,
      peakCpu: episode.peakCpu,
      top: top === null ? null : { threadId: top.threadId, title: top.title },
    };
    bb.realtime.publish(EPISODE_OPENED, signal);
  }

  // Killing a thread's processes: plan, show, then apply by plan id only.
  const killDeps = deps.kill ?? {
    readRows: () => readKillRows(systemProcessSource),
    signal: (pid: number, signal: Signal) => process.kill(pid, signal),
  };
  const selfPid = deps.kill?.selfPid ?? process.pid;
  const cores = Math.max(1, os.cpus().length);
  const machineShare = (cpuPercent: number) => Math.round((cpuPercent / cores) * 10) / 10;

  // Who is a subthread: thread → parent, from the thread list and lifecycle events.
  const parents = createThreadParents({
    list: async () =>
      (await bb.sdk.threads.list({ archived: false, limit: 200 })).map((thread) => ({
        id: thread.id,
        parentThreadId: thread.parentThreadId,
      })),
    warn: (message) => bb.log.warn(message),
  });

  // The rules text for threads reads this memory copy of the setting: it is
  // refreshed once at load and on every settings change, never on the thread-start path.
  // A change that arrives before the first read finishes wins over that older read.
  let agentInstructionsOn = true;
  let agentInstructionsChanged = false;
  void settings.get().then(
    (values) => {
      if (!agentInstructionsChanged) agentInstructionsOn = values.agentInstructions;
    },
    (error: unknown) => {
      bb.log.warn(`cannot read the agentInstructions setting: ${error instanceof Error ? error.message : String(error)}`);
    },
  );
  settings.onChange((next) => {
    agentInstructionsChanged = true;
    agentInstructionsOn = next.agentInstructions;
  });
  registerAgentInstructions({
    contribute: (provider) => bb.agents.contributeInstructions(provider),
    enabled: () => agentInstructionsOn,
    parentOf: (id) => parents.parentOf(id),
  });
  // The priorities the owner set, and the threads whose queued messages this plugin holds.
  const families = createFamilies({
    parents,
    priorities: createPriorityStore(db),
    waiting: createWaiting(bb.pluginId),
  });
  const recheckQueue = createRecheck(() => bb.experimental_hooks.recheck("message.dispatch"), (message) => bb.log.warn(message));
  // Until the seed settles, running main threads unknown to the directory count as subthreads,
  // and events missed while the plugin was down may have left queued messages waiting: ask BB to recheck.
  void parents.seed().finally(() => recheckQueue());

  // The thread limit follows the load (src/adapters/bb/limiter.ts).
  const run = deps.run ?? null;
  const limiter = createLimiter({
    cli:
      deps.limitCli ??
      (run === null
        ? { read: async () => null, set: async () => false, setAuto: async () => false }
        : createLimitCli(run, resolveBb(process.env, os.homedir()), async () => (await settings.get()).limitHostId)),
    store: limitStore,
    settings: () => settings.get(),
    load5: deps.load5 ?? (() => Math.round((os.loadavg()[1] / cores) * 100) / 100),
    now: () => Date.now(),
    warn: (message) => bb.log.warn(message),
    info: (message) => bb.log.info(message),
    onChanged: () => bb.realtime.publish(LIMIT_CHANGED, null),
    onRaised: () => recheckQueue(),
    async onStuck() {
      const latest = latestSample();
      const [top] = latest === null ? [] : (await view(latest)).threads;
      const signal: LimitStuckSignal = {
        limit: (await settings.get()).limitMin,
        top: top === undefined ? null : { threadId: top.threadId, title: top.title },
      };
      bb.log.info(`thread limit is at its minimum and the load stays; top thread ${signal.top?.threadId ?? "none"}`);
      bb.realtime.publish(LIMIT_STUCK, signal);
    },
  });
  bb.experimental_hooks.on(
    "message.dispatch",
    createDispatchHandler(
      createAdmissionGate({
        parents,
        families: families.forGate,
        limit: () => limiter.current(),
        listRunning: (options) => bb.sdk.threads.listRunning(options),
        timeoutMs: deps.listRunningTimeoutMs,
        warn: (message) => bb.log.warn(message),
      }),
      (message) => bb.log.warn(message),
    ),
  );
  // The directory follows each thread's parent; a place freed asks BB to re-ask the queue.
  for (const name of ["thread.active", "thread.idle", "thread.failed", "experimental_thread.parentChanged"] as const) {
    bb.events.on(name, ({ thread }) => parents.note(thread));
  }
  for (const name of ["thread.archived", "thread.deleted"] as const) {
    bb.events.on(name, ({ thread }) => {
      parents.forget(thread.id);
      try {
        families.forget(thread.id);
      } catch (error) {
        bb.log.warn(`cannot forget thread ${thread.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  }
  // BB tells every plugin about every queued row; the set keeps only the rows this plugin holds.
  // A row Pepel keeps is not rechecked when it is queued: a recheck re-queues the waiting rows and would loop.
  // A row Pepel held that moved to another plugin is rechecked once: its place may have freed for others,
  // and it cannot loop, because a released row is never released twice.
  bb.events.on("message.queued", ({ entry }) => {
    if (families.queued(entry)) recheckQueue();
  });
  for (const name of ["message.dispatched", "message.cancelled"] as const) {
    bb.events.on(name, ({ entry }) => {
      // Only a row Pepel held can free a place for another; BB reports every plugin's rows.
      if (families.gone(entry)) recheckQueue();
    });
  }
  for (const name of ["thread.idle", "thread.failed", "thread.archived", "thread.deleted", "experimental_thread.parentChanged"] as const) {
    bb.events.on(name, () => recheckQueue());
  }
  /** Subthreads (what the limit counts) and main threads that run a turn; null when BB's threads cannot be listed. */
  async function runningThreads() {
    try {
      const threads = await bb.sdk.threads.list({ archived: false, limit: 200 });
      const active = threads
        .filter((thread) => RUNNING.has(thread.status))
        .map((thread) => ({ threadId: thread.id, title: thread.title ?? null }));
      // Like the gate, count only the subthreads that run on the limit's host; with the host unknown, all of them.
      const limitHostId = limiter.current().hostId;
      const hosts = new Map<string, string | null>();
      if (limitHostId !== null) {
        try {
          const listed = await withTimeout((signal) => bb.sdk.threads.listRunning({ signal }), deps.listRunningTimeoutMs ?? DEFAULT_TIMEOUT_MS);
          for (const entry of listed) hosts.set(entry.id, entry.hostId);
        } catch {
          // The hosts are unknown: show every running subthread rather than none.
        }
      }
      const split = splitRunning(active, (id) => parents.parentOf(id), {
        limitHostId: hosts.size === 0 ? null : limitHostId,
        hostOf: (id) => hosts.get(id),
      });
      const titles = new Map(threads.map((thread) => [thread.id, thread.title ?? null]));
      const rows = families.status({
        limit: limiter.current().limit,
        running: split.running.map((entry) => ({ id: entry.threadId })),
        mains: split.mains.map((entry) => ({ id: entry.threadId })),
        runningIds: new Set(active.map((entry) => entry.threadId)),
        titleOf: (id) => titles.get(id) ?? null,
      });
      return { running: split.running.slice(0, 50), families: rows.slice(0, 50) };
    } catch {
      return null;
    }
  }
  /** The limit as the app shows it: the limiter's status plus who holds the places. */
  const limitView = async (status: LimitStatus) => {
    const threads = await runningThreads();
    return { ...status, running: threads?.running ?? null, families: threads?.families ?? null };
  };
  /** A refused hold is the user's input, not a server fault. */
  async function limitCall<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof LimitRefused) throw new PluginCliError(error.message, { code: "limit_refused" });
      throw error;
    }
  }
  const clockText = (at: number) => formatWhen(at);
  async function limitText(): Promise<string> {
    const status = await limiter.status();
    const { families: listed } = await limitView(status);
    return describeLimit(status, limitStore.changes(0, Date.now(), 5), clockText, listed).join("\n");
  }
  const plans = new Map<string, { plan: KillPlan; context: PlanContext; expiresAt: number }>();

  async function requireKillAllowed(): Promise<void> {
    if (!(await settings.get()).allowKill) {
      throw new PluginCliError("Killing thread processes is turned off (setting allowKill).", {
        code: "kill_disabled",
        hint: "bb plugin config makosh-pepel set allowKill true",
      });
    }
  }

  async function threadTitle(threadId: string): Promise<string | null> {
    const known = await directory.resolve([threadId]);
    if (!known.has(threadId)) {
      throw new PluginCliError(`No BB thread ${threadId}.`, { code: "thread_not_found" });
    }
    return known.get(threadId) ?? null;
  }

  function planContext(rows: readonly KillRow[]): PlanContext {
    return { uid: process.getuid?.() ?? -1, selfPids: ancestry(rows, selfPid) };
  }

  /**
   * The thread's plan, or with `select` the plan narrowed to one process:
   * by key from the popover, or by pid from the CLI, which takes that pid's
   * start time from the same table the plan is made from.
   */
  async function makePlan(threadId: string, select?: { key: string } | { pid: number }): Promise<KillPlanView> {
    await requireKillAllowed();
    const title = await threadTitle(threadId);
    const rows = await killDeps.readRows();
    const context = planContext(rows);
    const whole = planKill(rows, threadId, context);
    const pidRow = select !== undefined && "pid" in select ? rows.find((row) => row.pid === select.pid) : undefined;
    const key =
      select === undefined ? null : "key" in select ? select.key : (pidRow?.key ?? `${select.pid}@`);
    const plan = key === null ? whole : narrowPlan(whole, rows, key);
    const now = Date.now();
    for (const [id, entry] of plans) if (entry.expiresAt <= now) plans.delete(id);
    while (plans.size >= MAX_PLANS) plans.delete(plans.keys().next().value as string);
    const planId = randomUUID();
    const expiresAt = now + PLAN_TTL_MS;
    plans.set(planId, { plan, context, expiresAt });
    return {
      planId,
      expiresAt,
      threadId,
      title,
      targets: plan.targets.map((target) => ({
        pid: target.pid,
        name: target.name,
        cpu: machineShare(target.cpuPercent),
        command: displayCommand(target.argv),
        key: target.key,
      })),
      excluded: plan.excluded.map((entry) => ({
        pid: entry.pid,
        name: entry.name,
        cpu: machineShare(entry.cpuPercent),
        reason: entry.reason,
      })),
      selected: plan.selected,
    };
  }

  /** The keys of what the thread's plan would target now; plans nothing to apply. */
  async function killTargets(threadId: string): Promise<{ keys: string[] }> {
    await requireKillAllowed();
    const rows = await killDeps.readRows();
    const plan = planKill(rows, threadId, planContext(rows));
    return { keys: plan.targets.flatMap((target) => (target.key === null ? [] : [target.key])) };
  }

  async function applyPlan(planId: string): Promise<KillResultView> {
    await requireKillAllowed();
    const entry = plans.get(planId);
    // One use per plan: a second click cannot replay it.
    plans.delete(planId);
    if (entry === undefined || entry.expiresAt <= Date.now()) {
      throw new PluginCliError("That kill plan expired or was already used. Review a fresh plan.", {
        code: "plan_expired",
      });
    }
    const result = await applyKill(entry.plan, {
      readRows: killDeps.readRows,
      context: entry.context,
      signal: killDeps.signal,
      sleep: killDeps.sleep ?? wait,
      log: (message) => bb.log.info(message),
    });
    return {
      ...result,
      outcomes: result.outcomes.map((outcome) => ({ ...outcome, cpu: machineShare(outcome.cpuPercent) })),
    };
  }

  async function isRunning(threadId: string): Promise<boolean> {
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      return RUNNING.has(thread.status);
    } catch {
      return false;
    }
  }

  // Which monitor exists does not change while the plugin is loaded: look once.
  const monitorRunner = deps.monitor ?? systemMonitorRunner;
  const monitor = findMonitor(monitorRunner).catch(() => null);


  // Cleanup: a plan of what could go, then the ticked rows (src/adapters/bb/cleanup-service.ts).
  /** Threads with no turn, nothing in the background and no activity for the idle window. */
  async function idleThreads(): Promise<IdleThread[]> {
    const { idleMinutes } = await settings.get();
    const now = Date.now();
    const threads = await bb.sdk.threads.list({ archived: false, limit: 200 });
    return threads.flatMap((thread) => {
      const activity = thread.activity;
      const busy =
        activity.activeBackgroundAgentCount + activity.activeBackgroundCommandCount +
        activity.activePlanModeCount + activity.activeWorkflowCount > 0;
      const updated = typeof thread.updatedAt === "number" ? thread.updatedAt : Date.parse(String(thread.updatedAt));
      const idle = isIdleThread(
        { running: RUNNING.has(thread.status), busy, lastActivityAt: Number.isFinite(updated) ? updated : null },
        now,
        idleMinutes,
      );
      return idle ? [{ id: thread.id, title: thread.title ?? thread.id }] : [];
    });
  }
  const pepelPath = resolveTool("pepel", os.homedir());
  function realCleanupSources(run: RunCommand): CleanupSource[] {
    const bbPath = resolveBb(process.env, os.homedir());
    return [
      ...createDockerSources(run, resolveTool("docker", os.homedir()), () => settings.get()),
      createTerminalsSource(run, bbPath, idleThreads),
      createProcessesSource({
        idleThreads,
        allowed: async () => (await settings.get()).allowKill,
        async preview(threadId) {
          const rows = await killDeps.readRows();
          const { targets } = planKill(rows, threadId, planContext(rows));
          return { targets: targets.map((target) => ({ pid: target.pid, name: target.name, key: target.key })) };
        },
        plan: (threadId) => makePlan(threadId),
        apply: (planId) => applyPlan(planId),
      }),
      createRuntimesSource({
        idleThreads,
        read: deps.readPepel ?? ((signal) => readPepel(signal, pepelPath)),
        release: deps.releasePepel ?? ((target, signal) => releasePepel(target, signal, pepelPath)),
        now: () => Date.now(),
      }),
      createStorageSource(run, bbPath),
    ];
  }
  const cleanup = createCleanupService({
    sources: deps.cleanupSources ?? (run === null ? [] : realCleanupSources(run)),
    now: () => Date.now(),
    newId: () => randomUUID(),
    info: (message) => bb.log.info(message),
  });
  const memoryFree: MemoryFree =
    deps.memoryFree ??
    (run === null
      ? { preview: async () => ({ available: false, text: "PEPEL is not installed." }), apply: async () => ({ ok: false, text: "PEPEL is not installed." }) }
      : createMemoryFree(run, pepelPath));

  // The usage summary: who uses what in BB, collected when asked (src/adapters/bb/usage-service.ts).
  const TOKEN_EVENT = "thread/tokenUsage/updated";
  const CONTEXT_EVENT = "thread/contextWindowUsage/updated";
  const usageDir = deps.usage?.dir ?? join(bb.server.experimental_dataDir, "plugins", "makosh-pepel", "usage");
  const readAllProcesses = deps.usage?.readProcesses ?? (run === null ? async () => [] : () => readProcesses(systemProcessSource));
  const usageStore = createUsageStore(db);
  const usageNow = deps.usage?.now ?? (() => Date.now());
  /** An agent's refresh within this of the last snapshot returns that snapshot: the page compares against it. */
  const TOOL_REFRESH_MS = 60_000;
  const usage = createUsageService({
    store: usageStore,
    sources: {
      readProcesses: readAllProcesses,
      readPlugins:
        deps.usage?.readPlugins ??
        (async () => {
          if (run === null) return null;
          const result = await run(resolveBb(process.env, os.homedir()), ["plugin", "list", "--json"], { timeoutMs: 30_000 });
          return result.code === 0 ? parsePluginList(parseJson(result.stdout)) : null;
        }),
      async listThreads() {
        const threads = await bb.sdk.threads.list({ archived: false, limit: THREAD_PAGE });
        return threads.map((thread) => {
          const updated = typeof thread.updatedAt === "number" ? thread.updatedAt : Date.parse(String(thread.updatedAt));
          return { id: thread.id, title: thread.title ?? null, updatedAt: Number.isFinite(updated) ? updated : null };
        });
      },
      async threadLoad() {
        const now = await readNow();
        return (now?.threads ?? []).map((thread) => ({ threadId: thread.threadId, cpu: thread.cpu, memBytes: thread.memBytes }));
      },
      async latestEvent(threadId, kind) {
        const [event] = await bb.sdk.threads.events.list({
          threadId,
          types: [kind === "tokens" ? TOKEN_EVENT : CONTEXT_EVENT],
          order: "desc",
          limit: "1",
        });
        return (event as { data?: unknown } | undefined)?.data ?? null;
      },
    },
    stacks:
      deps.usage?.stacks !== undefined
        ? deps.usage.stacks
        : run === null
          ? null
          : createStackSampler({
              platform: process.platform,
              uid: typeof process.getuid === "function" ? process.getuid() : null,
              // Apart from the exports: a full report names the user's directories.
              dir: join(usageDir, "stacks"),
              run,
              readProcesses: readAllProcesses,
              now: () => Date.now(),
            }),
    exportDir: usageDir,
    now: usageNow,
  });
  const usageView = () => ({ snapshot: usage.latest(), stacks: usage.stackSamples() });
  /** The summary as text: the last snapshot, or a new one when there is none or `refresh` asks. */
  async function usageText(refresh: boolean, maxRows: number): Promise<string> {
    const last = usage.latest();
    const reuse = last !== null && (!refresh || usageNow() - last.at < TOOL_REFRESH_MS);
    const snapshot = reuse ? last : await usage.collect();
    const lines = usageMarkdown(snapshot, { maxRows });
    for (const sample of usage.stackSamples()) lines.push("", ...stackMarkdown(sample, stamp(sample.at, undefined)));
    return lines.join("\n");
  }

  bb.rpc.register(rpcContract, {
    usageLatest: async () => usageView(),
    async usageCollect() {
      await usage.collect();
      return usageView();
    },
    async usageSample({ pid }) {
      const result = await usage.sample(pid);
      bb.log.info(`stack sample of pid ${pid} from the app: ${result.ok ? result.sample.role : `refused (${result.error})`}`);
      return result;
    },
    async usageExport({ titles }) {
      const files = await usage.export({ titles });
      bb.log.info(`usage exported ${titles ? "with" : "without"} thread titles`);
      return files;
    },
    cleanupPlan: () => cleanup.plan(),
    cleanupApply: ({ planId, rowIds }) => cleanup.apply(planId, rowIds),
    memoryFreePreview: () => memoryFree.preview(),
    async memoryFreeApply() {
      const result = await memoryFree.apply();
      bb.log.info(`memory free from the app: ${result.ok ? "done" : "failed"}`);
      return result;
    },
    limitStatus: async () => limitView(await limiter.status()),
    async prioritySet({ threadId, priority }) {
      const result = families.setPriority(threadId, priority);
      if (result === "unknown_thread") throw new PluginCliError(`No known thread ${threadId}.`, { code: "unknown_thread" });
      if (result === "not_a_main_thread") {
        throw new PluginCliError(`Thread ${threadId} is a subthread; only a main thread takes a priority.`, { code: "not_a_main_thread" });
      }
      bb.log.info(`priority of ${threadId} set to ${priority} from the app`);
      recheckQueue();
      bb.realtime.publish(LIMIT_CHANGED, null);
      return limitView(await limiter.status());
    },
    limitHold: ({ limit, hours }) =>
      limitCall(async () => {
        const status = await limiter.hold(limit, hours);
        bb.log.info(`subthread limit held at ${limit} for ${hours} h from the app`);
        bb.realtime.publish(LIMIT_CHANGED, null);
        return limitView(status);
      }),
    async limitRelease() {
      const status = await limiter.release();
      bb.realtime.publish(LIMIT_CHANGED, null);
      return limitView(status);
    },
    async limitAuto({ enabled }) {
      await settings.experimental_set({ autoLimit: enabled });
      bb.log.info(`automatic subthread limit turned ${enabled ? "on" : "off"} from the app`);
      bb.realtime.publish(LIMIT_CHANGED, null);
      return limitView(await limiter.status());
    },
    async overview() {
      const latest = latestSample();
      const threadIds = (latest?.threads ?? []).slice(0, TOP_THREADS).map((entry) => entry.threadId);
      const states = await Promise.all(threadIds.map(async (threadId) => [threadId, await isRunning(threadId)] as const));
      const { allowKill } = await settings.get();
      return {
        episodes: await viewEpisodes(store.episodes(0, Date.now(), 3), 3),
        running: Object.fromEntries(states),
        allowKill,
      };
    },
    killPlan: ({ threadId, process: key }) => makePlan(threadId, key === undefined ? undefined : { key }),
    killTargets: ({ threadId }) => killTargets(threadId),
    killApply: ({ planId }) => applyPlan(planId),
    async stopTurn({ threadId }) {
      await threadTitle(threadId);
      if (!(await isRunning(threadId))) {
        throw new PluginCliError(`Thread ${threadId} is not running a turn.`, { code: "not_running" });
      }
      await bb.sdk.threads.stop({ threadId });
      bb.log.info(`stopped the running turn of ${threadId} from the footer popover`);
      return { ok: true as const };
    },
    async openMonitor() {
      const result = await openMonitor(await monitor, monitorRunner);
      if (result.ok) bb.log.info(`opened ${result.app} from the app`);
      else bb.log.warn(result.error);
      return result;
    },
    watch(input) {
      const wasWatched = watched();
      lastHeartbeat = monotonic();
      watchedUntil = Math.max(watchedUntil, lastHeartbeat + watchLeaseMs);
      if (!wasWatched) {
        startReason = input?.reason ?? "unknown";
        wakeSampler();
      }
      return { leaseMs: watchLeaseMs, liveIntervalMs };
    },
    async status() {
      const { cpuThreshold, sampleIntervalSeconds } = await settings.get();
      const [open] = detector.open === null ? [null] : await viewEpisodes([detector.open], CULPRITS_SHOWN);
      const now = Date.now();
      return {
        latest: await viewLatest(),
        open,
        recent: bucketSamples(store.readings(now - RECENT_MS, now), now - RECENT_MS, now, RECENT_BUCKETS).points,
        cpuThreshold,
        sampleIntervalSeconds,
        monitor: await monitor.then((found) => (found === null ? null : { app: found.app, host: os.hostname().replace(/\.local$/, "") })),
      };
    },
    async timeline({ range }) {
      const { spanMs, buckets } = RANGE_SPECS[range];
      const to = Date.now();
      const from = to - spanMs;
      const { bucketMs, points } = bucketSamples(store.readings(from, to), from, to, buckets);
      return {
        from,
        to,
        bucketMs,
        points,
        episodes: await viewEpisodes(store.episodes(from, to, TIMELINE_EPISODE_LIMIT), CULPRITS_SHOWN),
        limits: limitStore.changes(from, to, TIMELINE_EPISODE_LIMIT),
      };
    },
  });

  // One ticker serves both cadences. Each tick is one reading: stored when
  // a sample is due, pushed live while a window holds the watch lease, and
  // skipped entirely when neither applies.
  bb.background.service("sampler", {
    async start(signal) {
      // A reload restarts the service; sampling again at once would count
      // one extra sample into the streak. Wait out the rest of the interval.
      const { sampleIntervalSeconds: seconds } = await settings.get();
      let storeAt = monotonic() + startupDelay(store.latestAt(), Date.now(), seconds * 1_000);
      let wasLive = false;
      while (!signal.aborted) {
        const tick = monotonic();
        const started = Date.now();
        const { sampleIntervalSeconds } = await settings.get();
        const due = tick >= storeAt;
        const live = watched();
        if (live && !wasLive) bb.log.info(`live readings started by a heartbeat (${startReason})`);
        if (!live && wasLive) {
          const ago = ((tick - lastHeartbeat) / 1_000).toFixed(1);
          bb.log.info(`live readings stopped: the last heartbeat arrived ${ago} s ago`);
        }
        wasLive = live;
        if (due || live) {
          try {
            const { live: now, stored } = await takeReading(started, { store: due });
            // Unloaded while `ps` ran: this generation must not write any more.
            if (signal.aborted) return;
            lastLive = now;
            lastLiveTick = tick;
            if (stored !== null) {
              lastStoredTick = tick;
              await record(stored);
            }
            if (live) {
              const payload: LiveSignal = await view(now);
              bb.realtime.publish(LIVE, payload);
            }
          } catch (error) {
            bb.log.warn(`sample failed: ${error instanceof Error ? error.message : String(error)}`);
          }
          if (due) storeAt = tick + sampleIntervalSeconds * 1_000;
        }
        // Asked again after the reading: a heartbeat that arrived during it
        // found no sleep to end.
        const next = watched() ? Math.min(storeAt, tick + liveIntervalMs) : storeAt;
        await sleep(Math.max(0, next - monotonic()), signal, (wake) => (wakeSampler = wake));
        wakeSampler = () => undefined;
      }
    },
  });

  /** Episodes overlapping [from, to] plus, optionally, what the window looked like. */
  async function historyText(options: {
    from: number;
    to: number;
    limit: number;
    culprits: number;
    summary: boolean;
  }): Promise<string> {
    const { from, to, limit, culprits, summary } = options;
    const lines = [`Hotspot history ${formatWhen(from)} → ${formatWhen(to)} (server-local time)`];
    if (summary) {
      const window = summarizeWindow(store.samples(from, to));
      const known = await directory.resolve(idsToResolve(window.threads, 5));
      lines.push("", "Window:", ...describeWindow(window, named(window.threads, known, 5)));
    }
    const episodes = await viewEpisodes(store.episodes(from, to, limit), culprits);
    lines.push("", episodes.length === 0 ? "No hot episodes in this window." : `Hot episodes, newest first (max ${limit}):`);
    for (const episode of episodes) lines.push(...describeEpisode(episode, culprits));
    return lines.join("\n");
  }

  function resolveWindow(since: string, until: string | undefined, now: number) {
    const from = parseWhen(since, now);
    const to = until === undefined ? now : parseWhen(until, now);
    if (from === null) return { error: `Cannot read time "${since}". Use ${WHEN_HELP}.` };
    if (to === null) return { error: `Cannot read time "${until}". Use ${WHEN_HELP}.` };
    if (from >= to) return { error: `"since" (${formatWhen(from)}) must be before "until" (${formatWhen(to)}).` };
    return { from, to };
  }

  bb.agents.registerTool({
    name: "hotspot_history",
    description:
      "Why was the Mac hot or slow, and which BB thread caused it? Returns recorded hot episodes " +
      "(thermal pressure above nominal or sustained high CPU) overlapping a time window, each " +
      "with its culprit threads ranked by CPU, plus a summary of CPU, memory used, swap, memory " +
      "pressure, thermal level and the busiest threads (CPU and peak memory) across the whole " +
      "window. Read-only; output is bounded.",
    instructions:
      "When the user asks why their Mac was hot, loud or slow at some time, call hotspot_history " +
      "with a window around that time (e.g. since \"15:00\", until \"16:00\") before guessing.",
    presentation: {
      label: { pending: "Reading Hotspot history", completed: "Read Hotspot history" },
    },
    parameters: z.object({
      since: z.string().max(40).default("24h").describe(`Window start: ${WHEN_HELP}. Default 24h.`),
      until: z.string().max(40).optional().describe(`Window end, same forms as since. Default now.`),
      limit: z.number().int().min(1).max(20).default(5).describe("Most episodes to list (1–20)."),
    }),
    async execute({ since, until, limit }) {
      const window = resolveWindow(since, until, Date.now());
      if ("error" in window) {
        return { content: [{ type: "text", text: window.error ?? "" }], isError: true };
      }
      const text = await historyText({ ...window, limit, culprits: 5, summary: true });
      return clampText(text, TOOL_MAX_CHARS);
    },
  });

  bb.agents.registerTool({
    name: "pepel_limit_status",
    description:
      "The subthread limit of the machine BB's server runs on, and why it is what it is: the current limit " +
      "(it counts only threads that have a parent; main threads are never held), the host's own overall " +
      "ceiling, whether Makosh Pepel adjusts the limit to the load, a hold the user set, the latest " +
      "changes with their reasons, and the main threads (a main thread with all its subthreads) with " +
      "their priority, share of the limit, places used and threads waiting. Read-only: it cannot change " +
      "the limit or a priority.",
    instructions:
      "Call pepel_limit_status when asked how many threads may run at once, why threads are queued, or why " +
      "the limit changed. To change the limit the user uses the Makosh Pepel popover.",
    presentation: {
      label: { pending: "Reading the thread limit", completed: "Read the thread limit" },
    },
    parameters: z.object({}),
    async execute() {
      return clampText(await limitText(), TOOL_MAX_CHARS);
    },
  });

  bb.agents.registerTool({
    name: "pepel_usage",
    description:
      "Who uses what in BB on the machine its server runs on: BB's own processes by role (window, server, host " +
      "daemon, plugin workers…) with CPU and memory, each plugin's handler calls, time and errors with the growth " +
      "since the previous snapshot, and each recently active thread's CPU, memory, tokens and context fill. " +
      "Also lists stack samples the user took from the Makosh Pepel page. Read-only: it cannot take a stack " +
      "sample, export a file or stop anything.",
    instructions:
      "Call pepel_usage when asked what in BB eats CPU, memory, tokens or context, or which plugin or thread is " +
      "the heavy one. Pass refresh: true for a new snapshot (taken at most once a minute); without it the last one is returned.",
    presentation: {
      label: { pending: "Reading BB usage", completed: "Read BB usage" },
    },
    parameters: z.object({
      refresh: z.boolean().default(false).describe("Take a new snapshot instead of returning the last one."),
    }),
    async execute({ refresh }) {
      return clampText(await usageText(refresh, 15), TOOL_MAX_CHARS);
    },
  });

  bb.cli.register(
    defineCli({
      name: "makosh-pepel",
      summary: "What loads the Mac, which BB thread causes it, and the thread limit",
      commands: {
        kill: cliCommand({
          summary: "Plan (and with --yes, apply) killing a thread's work processes (dev servers, builds, test runners), or with --pid one of them",
          positionals: [{ name: "threadId", description: "The thread whose processes to stop (thr_…)", required: true }],
          options: {
            pid: {
              type: "integer",
              min: 1,
              max: 2_147_483_647,
              description: "Only this process and the targets it started; nothing the thread's plan spares",
            },
            yes: { type: "boolean", description: "Apply the plan: SIGTERM, then SIGKILL after 5 s for survivors" },
            json: { type: "boolean", description: "Emit JSON" },
          },
          async run(input) {
            const threadId = threadIdSchema.safeParse(input.positionals.threadId);
            if (!threadId.success) {
              throw new PluginCliError(`"${input.positionals.threadId}" is not a thread id.`, {
                code: "invalid_thread",
                hint: "Pass an id like thr_abc12345; `bb makosh-pepel status` lists the busiest threads.",
              });
            }
            const pid = input.options.pid;
            const plan = await makePlan(threadId.data, pid === undefined ? undefined : { pid });
            if (!input.options.yes || plan.targets.length === 0) {
              if (input.options.json) return { exitCode: 0, stdout: JSON.stringify({ plan, applied: null }) };
              const lines = describeKillPlan(plan);
              if (plan.targets.length > 0) lines.push("", "Nothing was signalled. Run again with --yes to apply.");
              return { exitCode: 0, stdout: clampText(lines.join("\n"), CLI_MAX_CHARS) };
            }
            // Kills from the CLI need a person at a terminal; agents' shells
            // are refused here, and the popover is the one-click path.
            const caller = checkInteractiveCaller(await killDeps.readRows(), threadId.data);
            if (!caller.ok) {
              throw new PluginCliError(`Refusing --yes: ${caller.reason}.`, {
                code: "not_interactive",
                hint: "Kill from the Makosh Pepel popover in the BB sidebar footer, or run this command yourself in a terminal. Without --yes it only prints the plan.",
              });
            }
            const applied = await applyPlan(plan.planId);
            if (input.options.json) return { exitCode: 0, stdout: JSON.stringify({ plan, applied }) };
            const lines = [...describeKillPlan(plan), "", ...describeKillResult(applied)];
            return { exitCode: 0, stdout: clampText(lines.join("\n"), CLI_MAX_CHARS) };
          },
        }),
        cleanup: cliCommand({
          summary: "What a cleanup could remove now: Docker cache and images, idle threads' terminals, processes and runtimes, BB storage. Removes nothing",
          options: { json: { type: "boolean", description: "Emit JSON" } },
          async run(input) {
            const { reports } = await cleanup.plan();
            if (input.options.json) return { exitCode: 0, stdout: JSON.stringify({ reports }) };
            return { exitCode: 0, stdout: clampText(describeCleanup(reports).join("\n"), CLI_MAX_CHARS) };
          },
        }),
        usage: cliCommand({
          summary: "Who uses what in BB now: its processes by role, plugins' handler time, threads' CPU, memory, tokens and context",
          options: {
            export: { type: "boolean", description: "Write the summary to Markdown and JSON files and print their paths" },
            titles: { type: "boolean", description: "With --export: include thread titles (left out by default)" },
            json: { type: "boolean", description: "Emit JSON" },
          },
          async run(input) {
            await usage.collect();
            if (input.options.export) {
              const files = await usage.export({ titles: input.options.titles === true });
              if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(files) };
              const titles = input.options.titles === true ? "Thread titles are included." : "Thread titles are left out. Add --titles to include them.";
              return { exitCode: 0, stdout: `Wrote ${files.markdown}\nWrote ${files.json}\n${titles}` };
            }
            if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(usageView()) };
            return { exitCode: 0, stdout: clampText(await usageText(false, 40), CLI_MAX_CHARS) };
          },
        }),
        limit: cliCommand({
          summary: "The subthread limit, the host's overall ceiling, whether the limit follows the load, its latest changes, and each main thread's priority and share",
          options: { json: { type: "boolean", description: "Emit JSON" } },
          async run(input) {
            if (input.options.json) {
              const status = await limiter.status();
              return { exitCode: 0, stdout: JSON.stringify({ ...status, changes: limitStore.changes(0, Date.now(), 20) }) };
            }
            return { exitCode: 0, stdout: clampText(await limitText(), CLI_MAX_CHARS) };
          },
        }),
        status: cliCommand({
          summary: "Now: thermal level, CPU, memory, load, busiest threads and processes",
          options: { json: { type: "boolean", description: "Emit JSON" } },
          async run(input) {
            const now = await readNow();
            const latest = now === null ? null : await view(now);
            const [open] = detector.open === null ? [null] : await viewEpisodes([detector.open], 5);
            if (input.options.json) {
              const trimmed = open === null ? null : { ...open, others: open.others.slice(0, 5) };
              return { exitCode: 0, stdout: JSON.stringify({ latest, open: trimmed }) };
            }
            if (latest === null) {
              return { exitCode: 0, stdout: "No samples yet. The first arrives within one interval of loading." };
            }
            const lines = describeSample(latest);
            lines.push("", open === null ? "Not in a hot episode." : "Hot episode in progress:");
            if (open !== null) lines.push(...describeEpisode(open, 5));
            return { exitCode: 0, stdout: clampText(lines.join("\n"), CLI_MAX_CHARS) };
          },
        }),
        episodes: cliCommand({
          summary: "Hot episodes with their culprit threads, newest first",
          options: {
            since: {
              type: "string",
              default: "24h",
              description: `Window start: ${WHEN_HELP}`,
              aliases: ["from"],
            },
            until: { type: "string", description: "Window end, same forms as --since (default now)", aliases: ["to"] },
            limit: { type: "integer", min: 1, max: 50, default: 10, description: "Most episodes to list (1–50)" },
            json: { type: "boolean", description: "Emit JSON (top 5 culprits per episode)" },
          },
          async run(input) {
            const { since, until, limit, json } = input.options;
            const window = resolveWindow(since, until, Date.now());
            if ("error" in window) {
              throw new PluginCliError(window.error ?? "invalid window", {
                code: "invalid_time",
                hint: "Try `bb makosh-pepel episodes --since 24h` or `--since 15:00 --until 16:00`.",
              });
            }
            if (json) {
              const episodes = (await viewEpisodes(store.episodes(window.from, window.to, limit), 5)).map(
                (episode) => ({ ...episode, others: episode.others.slice(0, 5) }),
              );
              return { exitCode: 0, stdout: JSON.stringify({ ...window, episodes }) };
            }
            const text = await historyText({ ...window, limit, culprits: 3, summary: false });
            return { exitCode: 0, stdout: clampText(text, CLI_MAX_CHARS) };
          },
        }),
      },
    }),
  );

  async function prune(): Promise<void> {
    const { retentionDays } = await settings.get();
    const removed = store.prune(Date.now(), retentionDays);
    limitStore.prune(Date.now() - retentionDays * DAY_MS);
    usageStore.prune(Date.now() - retentionDays * DAY_MS);
    if (removed.samples + removed.episodes > 0) {
      bb.log.info(`pruned ${removed.samples} samples and ${removed.episodes} episodes`);
    }
  }
  bb.background.schedule("prune", "17 * * * *", prune);
}
