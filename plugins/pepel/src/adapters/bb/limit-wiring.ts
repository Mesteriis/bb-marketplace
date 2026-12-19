/**
 * Thread limit wiring: who is a subthread, the limiter that keeps the host's
 * limit in step with the load, the `message.dispatch` admission hook, the
 * events that feed them and ask BB to recheck its queue, and the limit as the
 * app and the agent tool show it (running subthreads and main-thread families).
 * Parts of the server that only read the limit take the handle this returns.
 */
import os from "node:os";
import type Database from "better-sqlite3";
import { PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { LimitStuckSignal } from "../../../lib/signals";
import { LIMIT_CHANGED, LIMIT_STUCK } from "../../../lib/signals";
import type { Sample, SampleView } from "../../../lib/schemas";
import { formatWhen } from "../../../lib/report";
import { describeLimit } from "../../core/limit-text";
import { waitCause } from "../../core/wait-cause";
import { createAdmissionGate, DEFAULT_TIMEOUT_MS, guardWeights, withTimeout } from "./admission-gate";
import { registerAgentInstructions } from "./agent-instructions";
import { createDispatchHandler, createRecheck, splitRunning } from "./dispatch-wiring";
import { createFamilies } from "./families";
import { createHeavyTracker } from "./heavy-tracker";
import { type LimitCli, createLimitCli } from "./limit-cli";
import type { LimitStore } from "./limit-store";
import { type LimitStatus, LimitRefused, createLimiter } from "./limiter";
import { createPriorityStore } from "./priority-store";
import type { RunCommand } from "./run-command";
import { resolveBb } from "./run-command";
import { RUNNING } from "./running-status";
import type { PepelSettings } from "./settings";
import { createThreadParents } from "./thread-parents";
import { createRecentRead, listAllPages } from "./thread-pages";
import { createWaiting } from "./waiting";

const QUEUE_READ_TIMEOUT_MS = 10_000;

/** The injection points of HotspotDeps that the limit wiring reads. */
export interface LimitDeps {
  run?: RunCommand;
  listRunningTimeoutMs?: number;
  limitCli?: LimitCli;
  load5?: () => number;
  /** How long one read of the thread list answers the status; default 2000. */
  threadsReadWindowMs?: number;
  now?: () => number;
  /** How long the start-up read of the queue may take; default 10000. */
  queueReadTimeoutMs?: number;
  /** Runs `run` after `ms` and returns what cancels it; default a timer that does not keep the process alive. */
  schedule?: (run: () => void, ms: number) => () => void;
  /** Logical cores, for turning a thread's share of the machine into cores; default the machine's. */
  cpuCores?: number;
}

function defaultSchedule(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}

export function createLimitWiring(args: {
  bb: BbPluginApi;
  settings: PepelSettings;
  db: Database.Database;
  limitStore: LimitStore;
  deps: LimitDeps;
  latestSample: () => Sample | null;
  view: (sample: Sample) => Promise<SampleView>;
}) {
  const { bb, settings, db, limitStore, deps, latestSample, view } = args;
  const cores = Math.max(1, os.cpus().length);

  // Who is a subthread: thread → parent, from the thread list and lifecycle events.
  const parents = createThreadParents({
    list: async () =>
      (await listAllPages((offset, limit) => bb.sdk.threads.list({ archived: false, limit, offset }))).map((thread) => ({
        id: thread.id,
        parentThreadId: thread.parentThreadId,
      })),
    warn: (message) => bb.log.warn(message),
  });

  // The rules text for threads and the weight of a place read this memory copy of the settings: it is
  // refreshed once at load and on every settings change, never on the thread-start path.
  // A change that arrives before the first read finishes wins over that older read.
  const mirror = { agentInstructions: true, heavyWeight: true, sampleIntervalSeconds: 60 };
  let mirrorChanged = false;
  void settings.get().then(
    (values) => {
      if (mirrorChanged) return;
      mirror.agentInstructions = values.agentInstructions;
      mirror.heavyWeight = values.heavyWeight;
      mirror.sampleIntervalSeconds = values.sampleIntervalSeconds;
    },
    (error: unknown) => {
      bb.log.warn(`cannot read the settings the thread rules use: ${error instanceof Error ? error.message : String(error)}`);
    },
  );
  settings.onChange((next) => {
    mirrorChanged = true;
    mirror.agentInstructions = next.agentInstructions;
    mirror.heavyWeight = next.heavyWeight;
    mirror.sampleIntervalSeconds = next.sampleIntervalSeconds;
    // Switching the weights off (or the interval, which moves the expiry) can change who weighs two.
    heavyChanged();
  });
  registerAgentInstructions({
    contribute: (provider) => bb.agents.contributeInstructions(provider),
    enabled: () => mirror.agentInstructions,
    parentOf: (id) => parents.parentOf(id),
  });
  // The status reads every thread; callers inside the window (popover refetches, the tool, the CLI) share one read.
  // Anything that changes the thread list or the queue drops it, so only requests with nothing in between share.
  const listThreads = createRecentRead(
    () => listAllPages((offset, limit) => bb.sdk.threads.list({ archived: false, limit, offset })),
    deps.now ?? (() => Date.now()),
    deps.threadsReadWindowMs ?? 2000,
  );
  // Which running threads keep a whole core busy (they take two places); read from memory on every decision.
  const heavy = createHeavyTracker({
    enabled: () => mirror.heavyWeight,
    now: deps.now ?? (() => Date.now()),
    intervalMs: () => mirror.sampleIntervalSeconds * 1_000,
  });
  const weightOf = guardWeights((id) => heavy.weightOf(id), (message) => bb.log.warn(message));
  // The priorities the owner set, and the threads whose queued messages this plugin holds.
  const families = createFamilies({
    parents,
    priorities: createPriorityStore(db),
    waiting: createWaiting(bb.pluginId, Date.now, () => {
      listThreads.invalidate();
      bb.realtime.publish(LIMIT_CHANGED, null);
    }),
  });
  // The rows BB already holds for this plugin (a restart empties the set). Not awaited: start-up does not
  // wait for it, and a row an event delivers meanwhile is kept as it is.
  void (async () => {
    const seed = families.beginWaitingSeed();
    try {
      seed.apply(
        await withTimeout(
          () => bb.sdk.threads.queue.list({ waitHolder: `plugin:${bb.pluginId}` }),
          deps.queueReadTimeoutMs ?? QUEUE_READ_TIMEOUT_MS,
          "queue read",
        ),
      );
    } catch (error) {
      seed.abandon();
      bb.log.warn(`cannot read the queue at start: ${error instanceof Error ? error.message : String(error)}`);
    }
  })();
  const recheckQueue = createRecheck(() => bb.experimental_hooks.recheck("message.dispatch"), (message) => bb.log.warn(message));
  // A weight that changes moves the places: a drop (the thread cooled down, the mark expired, the setting went off)
  // can free a place for a waiting thread, which BB only learns by a recheck, and any change shows in the popover.
  // `lastHeavy` is who weighed two at the last look; one look compares it with now, so a change set acts once.
  let lastHeavy = new Set<string>();
  let cancelExpiry: () => void = () => undefined;
  const schedule = deps.schedule ?? defaultSchedule;
  function heavyChanged(): void {
    try {
      const after = new Set(heavy.heavyIds());
      const changed = after.size !== lastHeavy.size || [...after].some((id) => !lastHeavy.has(id));
      const dropped = [...lastHeavy].some((id) => !after.has(id));
      lastHeavy = after;
      // The popover update must not be able to skip the recheck or the timer: a place would stay free for a waiter.
      try {
        if (changed) bb.realtime.publish(LIMIT_CHANGED, null);
      } catch (error) {
        bb.log.warn(`popover update: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (dropped) recheckQueue();
      armExpiry();
    } catch (error) {
      bb.log.warn(`weights of places: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // One timer, no polling: set for the moment the marks run out (last stored sample + 3 intervals), and re-set by
  // every stored sample. It is only armed while someone is heavy; when it fires the sampler slept, so nobody else
  // would notice. It does no I/O, and the same look as everywhere else decides whether anything changed.
  function armExpiry(): void {
    cancelExpiry();
    cancelExpiry = () => undefined;
    if (lastHeavy.size === 0) return;
    const now = deps.now ?? (() => Date.now());
    cancelExpiry = schedule(() => heavyChanged(), Math.max(0, heavy.expiresAt() - now()) + 1);
  }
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
        weightOf,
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
    bb.events.on(name, ({ thread }) => {
      listThreads.invalidate();
      parents.note(thread);
    });
  }
  for (const name of ["thread.archived", "thread.deleted"] as const) {
    bb.events.on(name, ({ thread }) => {
      listThreads.invalidate();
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
      const threads = await listThreads();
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
        weightOf,
        mains: split.mains.map((entry) => ({ id: entry.threadId })),
        runningIds: new Set(active.map((entry) => entry.threadId)),
        titleOf: (id) => titles.get(id) ?? null,
      });
      const running = split.running.slice(0, 50).map((entry) => ({ ...entry, weight: weightOf(entry.threadId) }));
      return { running, families: rows.slice(0, 50), titles };
    } catch {
      return null;
    }
  }
  /** The limit as the app shows it: the limiter's status plus who holds the places. */
  const limitView = async (status: LimitStatus) => {
    const threads = await runningThreads();
    return { ...status, running: threads?.running ?? null, families: threads?.families ?? null, queue: waitingQueue(threads?.titles) };
  };
  /** Who waits for a place, longest first, at most 50; a title or a family unknown shows as null. */
  function waitingQueue(titles: ReadonlyMap<string, string | null> | undefined) {
    return families.waitingRows().slice(0, 50).map((row) => ({
      threadId: row.threadId,
      title: titles?.get(row.threadId) ?? null,
      familyId: parents.rootOf(row.threadId) ?? null,
      cause: waitCause(row.reason),
      reason: row.reason,
      since: row.since,
    }));
  }
  /**
   * One stored sample's load, for the weight of a place: every thread's share of the machine becomes cores,
   * and the threads running now are asked of BB (bounded). Never throws; without the running list nothing is
   * recorded, and the marks run out by themselves after three intervals.
   * `at` is when the sample was taken (its start), not when this runs: the bounded `listRunning` wait can delay
   * `observe` by up to its timeout, so a mark is judged from the sample's own time.
   */
  async function observeLoad(at: number, shares: ReadonlyMap<string, number>): Promise<void> {
    try {
      const listed = await withTimeout((signal) => bb.sdk.threads.listRunning({ signal }), deps.listRunningTimeoutMs ?? DEFAULT_TIMEOUT_MS);
      const logical = deps.cpuCores ?? cores;
      const used = new Map([...shares].map(([id, share]) => [id, (share / 100) * logical] as const));
      heavy.observe(at, used, listed.map((entry) => entry.id));
      heavyChanged();
    } catch {
      // The marks expire on their own; nothing to report on every sample.
    }
  }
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
    const { families: listed, queue } = await limitView(status);
    return describeLimit(status, limitStore.changes(0, Date.now(), 5), clockText, listed, queue, Date.now()).join("\n");
  }

  return { parents, families, limiter, recheckQueue, runningThreads, observeLoad, limitView, limitCall, limitText };
}

export type LimitWiring = ReturnType<typeof createLimitWiring>;
