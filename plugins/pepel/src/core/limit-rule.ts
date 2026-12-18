/**
 * The rule that moves the plugin's subthread limit with the load.
 *
 * One call per stored sample. It lowers at once when the machine is
 * overloaded and raises one step after a run of calm samples, so the limit
 * follows a busy machine down quickly and comes back slowly. Pure: the
 * caller reads the sample and the current limit and applies the result.
 */

/** The kernel's memory pressure level; null where it cannot be read. */
export type Pressure = "normal" | "warn" | "critical" | null;

export interface LimitInput {
  /** One- and five-minute load averages divided by the core count. */
  load1: number;
  load5: number;
  pressure: Pressure;
  /** macOS thermal pressure 0–4 (2 is heavy); null where it cannot be read. */
  thermal: number | null;
  /** BB's part of the machine's CPU use, 0–1; null when it is not known. */
  bbShare: number | null;
}

export interface LimitState {
  /** Calm samples in a row. */
  calm: number;
  /** Samples since the limit was last lowered. */
  sinceLowered: number;
  /** Samples in a row that asked to go below the minimum. */
  floorStreak: number;
}

export interface LimitConfig {
  min: number;
  max: number;
  /** The host's own automatic limit; the rule never raises past it. */
  hostMax: number;
  /** Below this share of the CPU, load and heat are someone else's and do not lower the limit. */
  foreignShare: number;
}

export type LimitCause = "clamp" | "memory" | "load" | "thermal" | "calm" | "foreign" | "cooldown";

export interface LimitDecision {
  limit: number;
  state: LimitState;
  /** Why the limit changed, or why a wanted change was held back; null when nothing was wanted. */
  cause: LimitCause | null;
  /** True on the sample that makes it three in a row asking to go below the minimum. */
  stuck: boolean;
}

/** Calm samples that earn one step up. */
const CALM_SAMPLES = 5;
/** A lowering is allowed again on this sample after the previous one. */
const COOLDOWN_SAMPLES = 3;
const STUCK_SAMPLES = 3;
const HEAVY_THERMAL = 2;
/** Load per core from which the machine counts as loaded; below it, a sample can be calm. */
const LOADED = 0.8;

/** No calm run yet, and far enough from any lowering that the first one is not held back. */
export const INITIAL_LIMIT_STATE: LimitState = { calm: 0, sinceLowered: COOLDOWN_SAMPLES, floorStreak: 0 };

/** The step the sample asks for, strongest reason first; null when it asks for none. */
function wantedStep(input: LimitInput): { by: number; cause: "memory" | "load" | "thermal" } | null {
  if (input.pressure === "critical") return { by: 2, cause: "memory" };
  if (input.load1 > 2.0) return { by: 2, cause: "load" };
  if (input.load1 >= 1.5) return { by: 1, cause: "load" };
  if (input.pressure === "warn") return { by: 1, cause: "memory" };
  // Heat counts only while the machine is loaded: macOS can report heavy
  // thermal pressure for hours with cores to spare, and fewer threads would
  // not cool it then.
  if (input.thermal !== null && input.thermal >= HEAVY_THERMAL && input.load1 >= LOADED) return { by: 1, cause: "thermal" };
  return null;
}

function isCalm(input: LimitInput): boolean {
  return (
    input.load1 < LOADED &&
    input.load5 < 1.0 &&
    (input.pressure === "normal" || input.pressure === null)
  );
}

export function decideLimit(input: LimitInput, current: number, state: LimitState, config: LimitConfig): LimitDecision {
  // Never above the host's own limit, whatever the configured bounds say.
  const high = Math.min(config.max, config.hostMax);
  const low = Math.min(config.min, high);
  if (current < low || current > high) {
    return { limit: Math.min(high, Math.max(low, current)), state, cause: "clamp", stuck: false };
  }

  const elapsed = state.sinceLowered + 1;
  const wanted = wantedStep(input);
  const foreign = input.bbShare !== null && input.bbShare < config.foreignShare;
  // Load and heat BB did not cause are set aside; a memory warning beside them still counts.
  const step =
    wanted !== null && wanted.cause !== "memory" && foreign && input.pressure === "warn"
      ? { by: 1, cause: "memory" as const }
      : wanted;
  if (step !== null) {
    if (step.cause !== "memory" && foreign) {
      return { limit: current, state: { calm: 0, sinceLowered: elapsed, floorStreak: 0 }, cause: "foreign", stuck: false };
    }
    const floorStreak = current === low ? state.floorStreak + 1 : 0;
    const stuck = floorStreak === STUCK_SAMPLES;
    if (current === low) {
      return { limit: current, state: { calm: 0, sinceLowered: elapsed, floorStreak }, cause: null, stuck };
    }
    if (elapsed < COOLDOWN_SAMPLES) {
      return { limit: current, state: { calm: 0, sinceLowered: elapsed, floorStreak }, cause: "cooldown", stuck };
    }
    return {
      limit: Math.max(low, current - step.by),
      state: { calm: 0, sinceLowered: 0, floorStreak },
      cause: step.cause,
      stuck,
    };
  }

  if (!isCalm(input)) {
    return { limit: current, state: { calm: 0, sinceLowered: elapsed, floorStreak: 0 }, cause: null, stuck: false };
  }
  const calm = state.calm + 1;
  if (calm < CALM_SAMPLES) {
    return { limit: current, state: { calm, sinceLowered: elapsed, floorStreak: 0 }, cause: null, stuck: false };
  }
  const raised = Math.min(high, current + 1);
  return {
    limit: raised,
    state: { calm: 0, sinceLowered: elapsed, floorStreak: 0 },
    cause: raised > current ? "calm" : null,
    stuck: false,
  };
}
