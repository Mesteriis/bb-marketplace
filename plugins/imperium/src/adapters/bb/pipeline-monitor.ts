import { sampleDispatcher } from "../../core/observability/health/dispatcher.ts";
import type { DispatcherCause, DispatcherHealth, DispatcherWork, ProbeState } from "../../core/ports/dispatcher-health.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { ACTIVITY_CHANNEL } from "./executor-attention.ts";
import { createHostReader } from "./host-read.ts";

const PERIOD = 30_000;
const LATE = 300_000;
const GAP = 3 * PERIOD;
const HOST_TIMEOUT = 8_000;
const HOST_MARGIN = 60_000;
const RETRY_AFTER = 120_000;
const MAX_RESTARTS = 3;
type Queue = { readonly head: string; readonly since: number };
type Restart = "pass_failed" | "pass_missing";
type Alarm = { readonly cause: DispatcherCause; readonly since: number };
type Movement = { readonly at: number; readonly budget: number };
type Pass = Pick<DispatcherHealth, "startedAt" | "finishedAt" | "running" | "failed"> & {
  readonly finished: number | null;
  readonly movement: Movement;
  readonly failures: number;
  readonly calling: boolean;
};
const steady = () => performance.now();
const queue = (old: Queue | null, head: string | null, now: number): Queue | null =>
  head === null ? null : old?.head === head ? old : { head, since: now };
const stalled = (head: Queue | null, now: number): head is Queue => head !== null && now - head.since >= LATE;
const deadline = (movement: Movement) => movement.at + movement.budget;

function hung(state: Pass, now: number, continuous: number): Alarm | null {
  if (!state.running) return null;
  const since = Math.max(continuous, state.movement.at);
  return now - since >= state.movement.budget ? { cause: "pass_hung", since } : null;
}

function consecutive(prior: ReadonlyMap<string, number>, results: ReadonlyMap<string, boolean>): Map<string, number> {
  const count = new Map<string, number>();
  for (const [area, ok] of results) {
    if (!ok) count.set(area, (prior.get(area) ?? 0) + 1);
  }
  return count;
}

export function pipelinePass(now: () => number, elapsed = steady) {
  let state: Omit<Pass, "movement" | "failures" | "calling"> = {
    startedAt: null, finishedAt: null, running: false, failed: false, finished: null,
  };
  let advanced = elapsed();
  let active: Map<symbol, Movement> | undefined;
  let streaks = new Map<string, number>();
  let results = new Map<string, boolean>();

  function outcome(area: string, ok: boolean): void {
    results.set(area, results.get(area) !== false && ok);
    advanced = elapsed();
  }

  return {
    read(): Pass {
      let movement: Movement | undefined;
      for (const call of active?.values() ?? []) {
        if (movement === undefined || deadline(call) < deadline(movement)) movement = call;
      }
      return { ...state, movement: movement ?? { at: advanced, budget: LATE }, failures: Math.max(0, ...streaks.values()), calling: movement !== undefined };
    },
    outcome,
    reporter(area: string) {
      const current = active;
      return (ok: boolean) => { if (current !== undefined && active === current) outcome(area, ok); };
    },
    observe<T>(budget: number, call: () => T): T {
      const current = active;
      if (current === undefined) return call();
      const id = Symbol();
      current.set(id, { at: elapsed(), budget: budget + HOST_MARGIN });
      const done = () => { current.delete(id); if (active === current) advanced = elapsed(); };
      let result: T;
      try { result = call(); } catch (error) { done(); throw error; }
      if (result !== null && typeof (result as PromiseLike<unknown> | undefined)?.then === "function") {
        return Promise.resolve(result).finally(done) as T;
      }
      done();
      return result;
    },
    async run(pass: () => Promise<void>): Promise<void> {
      state = { ...state, startedAt: now(), running: true };
      advanced = elapsed();
      active = new Map();
      results = new Map();
      let failed = true;
      try {
        await pass();
        failed = false;
      } finally {
        outcome("", !failed);
        streaks = consecutive(streaks, results);
        active = undefined;
        state = { ...state, finishedAt: now(), finished: elapsed(), running: false, failed };
      }
    },
  };
}

interface Monitor {
  readonly bootId: string;
  readonly health: () => DispatcherHealth;
  readonly stop: () => void;
}
const monitors = new Map<string, Monitor>();

function current(context: TransportsContext): Monitor | undefined {
  const found = monitors.get(context.nodeId);
  return found?.bootId === context.bootId ? found : undefined;
}

export const pipelineMonitorStarted = (context: TransportsContext): boolean => current(context) !== undefined;
export const pipelineHealth = (context: TransportsContext): DispatcherHealth | null => current(context)?.health() ?? null;

/** Наблюдатель не ждёт завершения прохода. Каждые 30 с делает одну проверку: базу или BB. */
export function startPipelineMonitor(context: TransportsContext, pass: () => Pass, kick: (reason: Restart) => void, elapsed = steady): () => void {
  monitors.get(context.nodeId)?.stop();
  const now = context.clock.now;
  const cancel = new AbortController();
  const hostRead = createHostReader({ defaultTimeoutMs: HOST_TIMEOUT });
  let last = elapsed();
  let continuous = last;
  let dueSince: number | null = null;
  let inspectStorage = true;
  let storage: ProbeState = "unknown";
  let storageFailures = 0;
  let bb: ProbeState = "unknown";
  let bbFailures = 0;
  let work: DispatcherWork | null = null;
  let commands: Queue | null = null;
  let signals: Queue | null = null;
  let alarm: Alarm | null = null;
  let retries = 0;
  let retryAt = 0;
  let recoveredAt: number | null = null;

  const active = () => !cancel.signal.aborted && !context.stopping?.() && context.reconciled();
  const hasWork = () => (work?.runnable ?? 0) > 0 || commands !== null || signals !== null;
  const clockGap = (at: number) => at < last || at - last > GAP;

  function show(cause: DispatcherCause | null, since: number): void {
    if (cause === (alarm?.cause ?? null)) return;
    alarm = cause === null ? null : { cause, since };
    try { context.bb.realtime.publish(ACTIVITY_CHANNEL, {}); }
    catch { /* Окно дочитает состояние обычным способом. */ }
  }

  function normal(at: number): void {
    continuous = at;
    dueSince = null;
    commands = signals = null;
    work = null;
    bbFailures = 0;
    storageFailures = 0;
    bb = storage = "unknown";
    inspectStorage = true;
    show(null, at);
  }

  function assessWork(at: number, ready: number): void {
    const state = pass();
    const stuck = hung(state, at, continuous);
    if (stuck !== null) return show(stuck.cause, stuck.since);
    const failure = recover(state, at, ready);
    if (failure !== null) return show(failure.cause, failure.since);
    if (stalled(commands, at)) return show("commands", commands.since);
    if (stalled(signals, at)) return show("signals", signals.since);
    show(null, at);
  }

  function recover(state: Pass, at: number, ready: number): Alarm | null {
    if (!state.failed && state.failures === 0 && state.finished !== recoveredAt) {
      recoveredAt = state.finished;
      retries = 0;
      retryAt = 0;
    }
    const since = Math.max(ready, state.finished ?? ready);
    const overdue = at - since;
    if (!state.running && overdue >= (state.failed ? RETRY_AFTER : LATE)) retry(state.failed ? "pass_failed" : "pass_missing", at);
    if (state.failures >= 3) return { cause: "pass_failed", since: at };
    return !state.running && overdue >= LATE ? { cause: "pass_missing", since } : null;
  }

  function retry(reason: Restart, at: number): void {
    if (at < retryAt || retries >= MAX_RESTARTS) return;
    retryAt = at + RETRY_AFTER * 2 ** retries;
    retries += 1;
    kick(reason);
  }

  function assess(at: number): void {
    if (!active()) return;
    if (storage === "unavailable") {
      if (storageFailures >= 2) show("storage", at);
      return;
    }
    if ((!hasWork() && !pass().calling) || storage !== "ok") {
      dueSince = null;
      return show(null, at);
    }
    dueSince ??= at;
    if (bbFailures >= 2) return show("bb", at);
    assessWork(at, dueSince);
  }

  function readStorage(at: number): void {
    const read = sampleDispatcher(context.storage.uow, now(), context.effects?.held() ? context.effects.holds : undefined);
    storage = read.state;
    storageFailures = storage === "unavailable" ? storageFailures + 1 : 0;
    work = read.sample?.work ?? null;
    commands = queue(commands, read.sample?.command ?? null, at);
    signals = queue(signals, read.sample?.signal ?? null, at);
  }

  function pulse(): void {
    if (!active()) return;
    const at = elapsed();
    if (clockGap(at)) normal(at);
    last = at;
    if (inspectStorage) {
      readStorage(at);
      assess(at);
    } else {
      const observed = continuous;
      void hostRead({ signal: cancel.signal }, (signal) => context.bb.sdk.hosts.list({ signal })).then((result) => {
        const received = elapsed();
        if (!active() || observed !== continuous || clockGap(received)) return;
        bb = result.ok ? "ok" : "unavailable";
        bbFailures = result.ok ? 0 : bbFailures + 1;
        assess(received);
      });
    }
    inspectStorage = !inspectStorage;
  }

  const timer = setInterval(pulse, PERIOD);
  const monitor: Monitor = {
    bootId: context.bootId,
    health: () => {
      const { startedAt, finishedAt, running, failed } = pass();
      const wall = (at: number) => now() - (elapsed() - at);
      return {
        startedAt, finishedAt, running, failed, storage, bb, work,
        commandsSince: commands && wall(commands.since), signalsSince: signals && wall(signals.since),
        alert: alarm && { cause: alarm.cause, since: wall(alarm.since), minutes: Math.max(1, Math.floor((elapsed() - alarm.since) / 60_000)) },
      };
    },
    stop: () => {
      clearInterval(timer);
      cancel.abort();
      if (monitors.get(context.nodeId) === monitor) monitors.delete(context.nodeId);
    },
  };
  monitors.set(context.nodeId, monitor);
  return monitor.stop;
}
