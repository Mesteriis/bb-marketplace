/**
 * Keeps the host's thread limit in step with the load.
 *
 * After every stored sample it reads the host limit, lets the rule
 * (src/core/limit-rule.ts) decide, writes a changed limit back and journals
 * it. It only ever touches the host's own override: never the overall limit,
 * and never a running thread.
 */
import { type LimitCause, type LimitInput, INITIAL_LIMIT_STATE, decideLimit } from "../../core/limit-rule";
import type { LimitCli } from "./limit-cli";
import type { LimitChange, LimitStore } from "./limit-store";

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
  /** False when `bb concurrency-limit` cannot be read or the host cannot be told apart. */
  available: boolean;
  hostId: string | null;
  /** The host's limit: its override, or the automatic limit while it has none. */
  limit: number | null;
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
}

export class LimitRefused extends Error {}

/** BB's part of the machine's CPU use, 0–1; null when it is unknown or the CPU is all but idle. */
function bbShare(sample: LimiterSample): number | null {
  if (sample.bb === null || sample.cpu < 1) return null;
  return Math.min(1, sample.bb.cpu / sample.cpu);
}

export function createLimiter(deps: LimiterDeps) {
  const { cli, store } = deps;
  let unavailableLogged = false;
  // One decision at a time: a hold set while a sample is being decided must
  // not be overwritten by that sample's state.
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  }

  async function readHost() {
    const host = await cli.read();
    if (host === null) {
      if (!unavailableLogged) deps.warn("thread limit unavailable: `bb concurrency-limit status` gave no usable host");
      unavailableLogged = true;
      return null;
    }
    unavailableLogged = false;
    return { ...host, limit: host.override ?? host.automatic };
  }

  function journal(change: LimitChange): void {
    store.add(change);
    deps.onChanged(change);
  }

  const outside = (at: number, from: number, to: number): LimitChange => ({
    at, from, to, source: "manual", cause: null, load1: null, load5: null, pressure: null, thermal: null, bbShare: null,
  });

  async function status(): Promise<LimitStatus> {
    const [host, settings] = await Promise.all([readHost(), deps.settings()]);
    const state = store.state();
    const now = deps.now();
    return {
      available: host !== null,
      hostId: host?.hostId ?? null,
      limit: host?.limit ?? null,
      automatic: host?.automatic ?? null,
      auto: settings.autoLimit,
      hold: state.hold !== null && state.hold.until > now ? state.hold : null,
      min: settings.limitMin,
      max: settings.limitMax,
      last: store.changes(0, now, 1)[0] ?? null,
    };
  }

  return {
    status,

    /** One stored sample: maybe move the limit. Never throws. */
    onSample(sample: LimiterSample): Promise<void> {
      return serial(async () => {
        const host = await readHost();
        if (host === null) return;
        const now = deps.now();
        let state = store.state();

        // A value we neither set nor saw before was changed outside the
        // plugin. It becomes the new starting point, and ends a hold.
        if (state.lastSeen !== null && state.lastSeen !== host.limit) {
          journal(outside(now, state.lastSeen, host.limit));
          state = { ...state, hold: null, rule: INITIAL_LIMIT_STATE };
        }
        state = { ...state, lastSeen: host.limit };
        if (state.hold !== null && state.hold.until <= now) state = { ...state, hold: null, rule: INITIAL_LIMIT_STATE };

        const settings = await deps.settings();
        if (state.hold !== null || !settings.autoLimit) {
          store.saveState(state);
          return;
        }

        const input: LimitInput = {
          load1: sample.load,
          load5: deps.load5(),
          pressure: sample.memory?.pressure ?? null,
          thermal: sample.thermal,
          bbShare: bbShare(sample),
        };
        const decision = decideLimit(input, host.limit, state.rule, {
          min: settings.limitMin,
          max: settings.limitMax,
          hostMax: host.automatic,
          foreignShare: settings.foreignSharePercent / 100,
        });

        if (decision.limit !== host.limit) {
          // `bb` can time out after BB took the value: look before calling it a failure.
          const written = (await cli.set(host.hostId, decision.limit)) || (await readHost())?.limit === decision.limit;
          if (!written) {
            // Keep the rule's state as it was, so the next sample decides again.
            deps.warn(`could not set the thread limit of ${host.hostId} to ${decision.limit}`);
            store.saveState(state);
            return;
          }
          const cause: LimitCause | null = decision.cause;
          journal({
            at: now, from: host.limit, to: decision.limit, source: "rule", cause,
            load1: input.load1, load5: input.load5, pressure: input.pressure, thermal: input.thermal, bbShare: input.bbShare,
          });
          deps.info(`thread limit ${host.limit} → ${decision.limit} (${cause ?? "rule"})`);
          state = { ...state, lastSeen: decision.limit };
        }
        state = { ...state, rule: decision.state };
        if (decision.stuck && (state.lastStuckAt === null || now - state.lastStuckAt >= STUCK_EVERY_MS)) {
          state = { ...state, lastStuckAt: now };
          await deps.onStuck();
        }
        store.saveState(state);
      }).catch((error: unknown) => {
        deps.warn(`thread limit step failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    },

    /** Pin the limit for some hours; the rule stays out until then. */
    hold(limit: number, hours: number): Promise<LimitStatus> {
      return serial(async () => {
        if (!(HOLD_HOURS as readonly number[]).includes(hours)) throw new LimitRefused("A hold lasts 1, 2, 4 or 8 hours.");
        const host = await readHost();
        if (host === null) throw new LimitRefused("The thread limit cannot be read right now.");
        if (!Number.isInteger(limit) || limit < 0 || limit > host.automatic) {
          throw new LimitRefused(`The limit must be a whole number from 0 to ${host.automatic}, this host's automatic limit.`);
        }
        if (limit !== host.limit && !(await cli.set(host.hostId, limit))) {
          throw new LimitRefused("BB did not accept the limit.");
        }
        const now = deps.now();
        if (limit !== host.limit) {
          journal({ ...outside(now, host.limit, limit), source: "hold" });
        }
        store.saveState({ ...store.state(), hold: { limit, until: now + hours * HOUR_MS }, lastSeen: limit, rule: INITIAL_LIMIT_STATE });
        return status();
      });
    },

    /** End a hold now; the rule resumes from the current limit. */
    release(): Promise<LimitStatus> {
      return serial(async () => {
        store.saveState({ ...store.state(), hold: null, rule: INITIAL_LIMIT_STATE });
        return status();
      });
    },
  };
}

export type Limiter = ReturnType<typeof createLimiter>;
