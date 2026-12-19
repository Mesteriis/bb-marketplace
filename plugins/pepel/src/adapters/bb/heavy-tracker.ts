/**
 * Remembers which running threads are heavy (src/core/heavy.ts), from the stored samples only: a live
 * reading taken while the popover is open never reaches it. The answer is read from memory; it is
 * 1 when the setting is off, when the thread is unknown, and when the last stored reading is older than
 * three intervals (the sampler slept, so the mark may be stale).
 */
import { type HeavyState, NOT_HEAVY, nextHeavy } from "../../core/heavy";

/** Intervals after the last stored reading when a heavy mark still counts. */
const FRESH_INTERVALS = 3;

export interface HeavyTrackerDeps {
  enabled(): boolean;
  now(): number;
  intervalMs(): number;
}

export function createHeavyTracker(deps: HeavyTrackerDeps) {
  let states = new Map<string, HeavyState>();
  let lastAt = Number.NEGATIVE_INFINITY;
  const fresh = (): boolean => deps.now() - lastAt <= FRESH_INTERVALS * deps.intervalMs();
  return {
    /**
     * One stored reading: `cores` by thread (a running thread missing from it used none), `running` the
     * threads that run now. Threads not running are forgotten, so the map never outgrows the running threads.
     */
    observe(at: number, cores: ReadonlyMap<string, number>, running: readonly string[]): void {
      const next = new Map<string, HeavyState>();
      for (const id of running) next.set(id, nextHeavy(states.get(id) ?? NOT_HEAVY, cores.get(id) ?? 0));
      states = next;
      lastAt = at;
    },
    weightOf(threadId: string): 1 | 2 {
      if (!deps.enabled()) return 1;
      if (!fresh()) return 1;
      return states.get(threadId)?.heavy === true ? 2 : 1;
    },
    /** The threads that weigh two places now (none with the setting off or a stale mark). */
    heavyIds(): string[] {
      if (!deps.enabled() || !fresh()) return [];
      return [...states].filter(([, state]) => state.heavy).map(([id]) => id);
    },
    /** When the marks run out unless another stored reading arrives (ms, on `deps.now`'s clock). */
    expiresAt: (): number => lastAt + FRESH_INTERVALS * deps.intervalMs(),
    /** How many threads are remembered. */
    size: (): number => states.size,
  };
}

export type HeavyTracker = ReturnType<typeof createHeavyTracker>;
