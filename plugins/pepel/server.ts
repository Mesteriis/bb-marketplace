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
import { createCleanupWiring } from "./src/adapters/bb/cleanup-wiring";
import { createUsageWiring } from "./src/adapters/bb/usage-wiring";
import { createLimitWiring } from "./src/adapters/bb/limit-wiring";
import { registerAgentTools } from "./src/adapters/bb/agent-tools";
import { registerCli } from "./src/adapters/bb/cli";
import { createHistoryText, resolveWindow } from "./src/adapters/bb/history-text";
import { createKillWiring } from "./src/adapters/bb/kill-wiring";
import { RUNNING } from "./src/adapters/bb/running-status";
import { defineSettings } from "./src/adapters/bb/settings";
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

/** BB's entry point: the plugin with its real sampler. */
export default function plugin(bb: BbPluginApi): Promise<void> {
  const env = bbEnv(process.env, { url: bb.server.loopbackBaseUrl, dataDir: bb.server.experimental_dataDir });
  return createHotspot(bb, { run: createSystemRun(env) });
}

/** The plugin, with the sampler injectable so tests can control its timing. */
export async function createHotspot(bb: BbPluginApi, deps: HotspotDeps = {}): Promise<void> {
  const settings = defineSettings(bb);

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
  const kill = createKillWiring({ bb, settings, directory, kill: deps.kill });
  const { killDeps, planContext, makePlan, killTargets, applyPlan, isRunning, threadTitle } = kill;
  const cores = Math.max(1, os.cpus().length);

  // The subthread limit: who is a subthread, the limiter and its events (src/adapters/bb/limit-wiring.ts).
  const run = deps.run ?? null;
  const limitWiring = createLimitWiring({
    bb,
    settings,
    db,
    limitStore,
    deps,
    latestSample,
    view,
  });
  const { parents, families, limiter, recheckQueue, limitView, limitCall, limitText } = limitWiring;

  // Which monitor exists does not change while the plugin is loaded: look once.
  const monitorRunner = deps.monitor ?? systemMonitorRunner;
  const monitor = findMonitor(monitorRunner).catch(() => null);


  // Cleanup: a plan of what could go, then the ticked rows (src/adapters/bb/cleanup-wiring.ts).
  const { cleanup, memoryFree } = createCleanupWiring({ bb, settings, kill, deps, run });

  // The usage summary: who uses what in BB, collected when asked (src/adapters/bb/usage-wiring.ts).
  const usageWiring = createUsageWiring({ bb, db, deps, run, readNow });
  const { usage, usageStore, usageView, usageText } = usageWiring;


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

  const historyText = createHistoryText({ store, directory, viewEpisodes });
  registerAgentTools({ bb, historyText, limitText, usageText });
  registerCli({
    bb,
    kill,
    cleanup,
    usage: usageWiring,
    limit: limitWiring,
    limitStore,
    status: { readNow, view, viewEpisodes, detector: { get open() { return detector.open; } } },
    history: { store, historyText, resolveWindow },
  });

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
