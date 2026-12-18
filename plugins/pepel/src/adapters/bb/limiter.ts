/**
 * Keeps the subthread limit in step with the load.
 *
 * The limit lives in the plugin's own state (limit-store.ts), not in BB's
 * built-in host limit. On the first sample the host's current override (or,
 * without one, the smaller of the host's limit and the configured maximum)
 * becomes the subthread limit, and the host limit goes back to `auto`; from
 * then on the host limit is only read, as the ceiling. After every stored
 * sample the rule (src/core/limit-rule.ts) decides, and a changed limit is
 * kept in the state and journalled. It never writes a number into the host
 * limit and never touches a running thread.
 */
import { type LimitCause, type LimitInput, INITIAL_LIMIT_STATE, decideLimit } from "../../core/limit-rule";
import type { HostLimit, LimitCli } from "./limit-cli";
import type { LimitChange, LimiterState, LimitStore } from "./limit-store";

/** How often, at most, the "limit is at its minimum and the load stays" signal is raised. */
const STUCK_EVERY_MS = 30 * 60_000;
const HOUR_MS = 60 * 60_000;
export const HOLD_HOURS = [1, 2, 4, 8] as const;

export interface LimiterSettings {
  autoLimit: boolean;
  limitMin: number;
  limitMax: number;
  foreignSharePercent: number;
}

/** The part of a stored sample the limiter reads. */
export interface LimiterSample {
  /** One-minute load average per core. */
  load: number;
  /** Machine-wide CPU busy, 0–100. */
  cpu: number;
  thermal: number | null;
  memory: { pressure: "normal" | "warn" | "critical" | null } | null;
  /** BB's CPU, as a share of the whole machine, 0–100; null when `ps` failed. */
  bb: { cpu: number } | null;
}

export interface LimitStatus {
  /** True once the subthread limit is known: taken over from the host and kept in the state. */
  available: boolean;
  hostId: string | null;
  /** The subthread limit. */
  limit: number | null;
  /** What the host's built-in limit enforces now; null when the host cannot be read. */
  ceiling: number | null;
  /** The host's automatic limit, one thread per processor. */
  automatic: number | null;
  auto: boolean;
  hold: { limit: number; until: number } | null;
  min: number;
  max: number;
  /** The newest journal row. */
  last: LimitChange | null;
}

export interface LimiterDeps {
  cli: LimitCli;
  store: LimitStore;
  settings(): Promise<LimiterSettings>;
  /** Five-minute load average per core, now. */
  load5(): number;
  now(): number;
  warn(message: string): void;
  info(message: string): void;
  onChanged(change: LimitChange): void;
  /** The limit sits at its minimum and the sample still asks for less. */
  onStuck(): void | Promise<void>;
  /** The subthread limit grew or a hold ended: queued messages may fit now. */
  onRaised(): void;
}

export class LimitRefused extends Error {}

/** BB's part of the machine's CPU use, 0–1; null when it is unknown or the CPU is all but idle. */
function bbShare(sample: LimiterSample): number | null {
  if (sample.bb === null || sample.cpu < 1) return null;
  return Math.min(1, sample.bb.cpu / sample.cpu);
}

/** The state once the subthread limit is known, with that limit as a plain number. */
interface Settled {
  state: LimiterState;
  host: HostLimit;
  limit: number;
}

/** The stored limit when there is one; an explicit guard so that no limit is ever invented. */
function known(state: LimiterState): number {
  if (state.limit === null) throw new Error("the subthread limit is not stored");
  return state.limit;
}

export function createLimiter(deps: LimiterDeps) {
  const { cli, store } = deps;
  const stored = store.state();
  // The limit and its host, in memory: `current()` answers from here, so a
  // caller that must not wait (the dispatch check) never touches `cli` or the database.
  let memory = { limit: stored.limit, hostId: stored.hostId };
  let unavailableLogged = false;
  let autoRefusedLogged = false;
  // One decision at a time: a hold set while a sample is being decided must
  // not be overwritten by that sample's state.
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  }

  async function readHost(): Promise<HostLimit | null> {
    const host = await cli.read();
    if (host === null) {
      if (!unavailableLogged) deps.warn("thread limit unavailable: `bb concurrency-limit status` gave no usable host");
      unavailableLogged = true;
      return null;
    }
    unavailableLogged = false;
    return host;
  }

  function saveState(state: LimiterState): void {
    store.saveState(state);
    memory = { limit: state.limit, hostId: state.hostId };
  }

  function journal(change: LimitChange): void {
    store.add(change);
    deps.onChanged(change);
  }

  function raised(): void {
    try {
      deps.onRaised();
    } catch (error) {
      deps.warn(`thread limit recheck failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const change = (at: number, from: number, to: number, source: LimitChange["source"]): LimitChange => ({
    at, from, to, source, cause: null, load1: null, load5: null, pressure: null, thermal: null, bbShare: null,
  });

  /**
   * Takes the host's limit over once, then hands the host's own limit back to
   * `auto`. The take-over is journalled when the limit is first stored; a
   * refused `auto` is tried again on the next call. A number someone else
   * puts into the host limit after that is left alone. Null when the host
   * cannot be read again after the release.
   */
  async function settle(first: HostLimit): Promise<Settled | null> {
    let host = first;
    let state = store.state();
    if (state.limit === null) {
      const settings = await deps.settings();
      const limit = host.override ?? Math.min(host.effective, settings.limitMax);
      state = { ...state, limit, hostId: host.hostId };
      saveState(state);
      journal(change(deps.now(), host.override ?? host.effective, limit, "migrate"));
      deps.info(`subthread limit ${limit} taken over from the host limit of ${host.hostId}`);
    }
    if (state.hostId !== host.hostId) {
      // The host that is read changed (limitHostId): the limit carries over, and the
      // new host's override, if any, is someone else's number, shown as the ceiling.
      state = { ...state, hostId: host.hostId, ceilingReleased: true };
      saveState(state);
      // Threads queued under the old host are now judged against the new one.
      raised();
    }
    if (!state.ceilingReleased) {
      if (host.override === null || (await cli.setAuto(host.hostId))) {
        autoRefusedLogged = false;
        state = { ...state, ceilingReleased: true };
        saveState(state);
        if (host.override !== null) {
          const fresh = await readHost();
          if (fresh === null) return null;
          host = fresh;
        }
      } else if (!autoRefusedLogged) {
        autoRefusedLogged = true;
        deps.warn(`could not hand the thread limit of ${host.hostId} back to auto; trying again at the next sample`);
      }
    }
    return { state, host, limit: known(state) };
  }

  /**
   * Ends the stored hold: gives back the limit that was in force before it
   * (capped at what the host enforces now when the host can be read; a hold
   * saved by 0.3.0 has none to give back and leaves the limit where it is),
   * resets the rule and journals the change when the number moves. The one
   * way a hold ends: release, expiry at a sample and expiry noticed by
   * `status`. Runs inside the serial queue.
   */
  async function endHold(at: number, hostRead?: HostLimit): Promise<HostLimit | null | undefined> {
    const state = store.state();
    if (state.hold === null) return hostRead;
    // A hold with no stored limit has nothing to restore: it is only dropped.
    if (state.limit === null) {
      saveState({ ...state, hold: null, previousLimit: null, rule: INITIAL_LIMIT_STATE });
      raised();
      return hostRead;
    }
    const held = state.limit;
    let restored = held;
    let host: HostLimit | null | undefined = hostRead;
    if (state.previousLimit !== null) {
      host = hostRead ?? (await readHost());
      restored = host === null ? state.previousLimit : Math.min(state.previousLimit, host.effective);
    }
    saveState({ ...state, limit: restored, hold: null, previousLimit: null, rule: INITIAL_LIMIT_STATE });
    if (restored !== held) journal(change(at, held, restored, "release"));
    raised();
    return host;
  }

  /** `hostRead`: a host already read for this call (null: unreadable); left out, it is read here. */
  async function readStatus(hostRead?: HostLimit | null): Promise<LimitStatus> {
    const [host, settings] = await Promise.all([hostRead !== undefined ? hostRead : readHost(), deps.settings()]);
    const state = store.state();
    const now = deps.now();
    return {
      available: memory.limit !== null,
      hostId: memory.hostId,
      limit: memory.limit,
      ceiling: host?.effective ?? null,
      automatic: host?.automatic ?? null,
      auto: settings.autoLimit,
      hold: state.hold !== null && state.hold.until > now ? state.hold : null,
      min: settings.limitMin,
      max: settings.limitMax,
      last: store.changes(0, now, 1)[0] ?? null,
    };
  }

  const holdExpired = (): boolean => {
    const { hold } = store.state();
    return hold !== null && hold.until <= deps.now();
  };

  /** The status; a hold that has run out is ended first, in the queue, so that it is ended once. */
  function status(): Promise<LimitStatus> {
    if (!holdExpired()) return readStatus();
    return serial(async () => {
      const host = holdExpired() ? await endHold(deps.now()) : undefined;
      return readStatus(host);
    });
  }

  return {
    status,

    /** The subthread limit and its host as last known; no I/O. */
    current(): { limit: number | null; hostId: string | null } {
      return { ...memory };
    },

    /** One stored sample: maybe move the limit. Never throws. */
    onSample(sample: LimiterSample): Promise<void> {
      return serial(async () => {
        const first = await readHost();
        if (first === null) return;
        const settled = await settle(first);
        if (settled === null) return;
        const { host } = settled;
        let { state, limit } = settled;
        const now = deps.now();

        if (state.hold !== null && state.hold.until <= now) {
          await endHold(now, host);
          state = store.state();
          limit = known(state);
        }

        const settings = await deps.settings();
        if (state.hold !== null || !settings.autoLimit) {
          saveState(state);
          return;
        }

        const input: LimitInput = {
          load1: sample.load,
          load5: deps.load5(),
          pressure: sample.memory?.pressure ?? null,
          thermal: sample.thermal,
          bbShare: bbShare(sample),
        };
        const decision = decideLimit(input, limit, state.rule, {
          min: settings.limitMin,
          max: settings.limitMax,
          hostMax: host.effective,
          foreignShare: settings.foreignSharePercent / 100,
        });

        let grew = false;
        if (decision.limit !== limit) {
          const cause: LimitCause | null = decision.cause;
          journal({
            at: now, from: limit, to: decision.limit, source: "rule", cause,
            load1: input.load1, load5: input.load5, pressure: input.pressure, thermal: input.thermal, bbShare: input.bbShare,
          });
          deps.info(`subthread limit ${limit} → ${decision.limit} (${cause ?? "rule"})`);
          grew = decision.limit > limit;
          limit = decision.limit;
          state = { ...state, limit };
        }
        state = { ...state, rule: decision.state };
        if (decision.stuck && (state.lastStuckAt === null || now - state.lastStuckAt >= STUCK_EVERY_MS)) {
          state = { ...state, lastStuckAt: now };
          await deps.onStuck();
        }
        saveState(state);
        if (grew) raised();
      }).catch((error: unknown) => {
        deps.warn(`thread limit step failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    },

    /** Pin the subthread limit for some hours; the rule stays out until then. */
    hold(limit: number, hours: number): Promise<LimitStatus> {
      return serial(async () => {
        if (!(HOLD_HOURS as readonly number[]).includes(hours)) throw new LimitRefused("A hold lasts 1, 2, 4 or 8 hours.");
        const host = await readHost();
        if (host === null) throw new LimitRefused("The thread limit cannot be read right now.");
        if (!Number.isInteger(limit) || limit < 0 || limit > host.automatic) {
          throw new LimitRefused(`The limit must be a whole number from 0 to ${host.automatic}, this host's automatic limit.`);
        }
        const settled = await settle(host);
        if (settled === null) throw new LimitRefused("The thread limit cannot be read right now.");
        const now = deps.now();
        // A hold that ran out unnoticed ends first, so this one replaces the limit it gave back.
        if (settled.state.hold !== null && settled.state.hold.until <= now) await endHold(now, settled.host);
        const state = store.state();
        const before = known(state);
        // A hold on a hold keeps the first previous limit.
        const previousLimit = state.hold !== null ? state.previousLimit : before;
        saveState({ ...state, limit, hold: { limit, until: now + hours * HOUR_MS }, previousLimit, rule: INITIAL_LIMIT_STATE });
        if (limit !== before) journal(change(now, before, limit, "hold"));
        if (limit > before) raised();
        return readStatus();
      });
    },

    /** End a hold now; the rule resumes from the limit it gave back. */
    release(): Promise<LimitStatus> {
      return serial(async () => {
        if (store.state().hold === null) saveState({ ...store.state(), rule: INITIAL_LIMIT_STATE });
        else await endHold(deps.now());
        return readStatus();
      });
    },
  };
}

export type Limiter = ReturnType<typeof createLimiter>;
