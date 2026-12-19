/**
 * Which subthreads are heavy: ones that keep a whole core busy. A thread turns heavy after two
 * stored readings in a row at a core or more and stops being heavy after two in a row below half a
 * core; between the thresholds the state holds, so the weight of a place does not flicker. Pure.
 */

export interface HeavyState {
  heavy: boolean;
  /** Readings in a row at or above the turn-on threshold. */
  high: number;
  /** Readings in a row below the turn-off threshold. */
  low: number;
}

export const NOT_HEAVY: HeavyState = { heavy: false, high: 0, low: 0 };

const ON_CORES = 1;
const OFF_CORES = 0.5;
const READINGS_IN_A_ROW = 2;

/** `cores`: how many cores the thread's processes used in this reading. */
export function nextHeavy(state: HeavyState, cores: number): HeavyState {
  const high = cores >= ON_CORES ? state.high + 1 : 0;
  const low = cores < OFF_CORES ? state.low + 1 : 0;
  const heavy = state.heavy ? low < READINGS_IN_A_ROW : high >= READINGS_IN_A_ROW;
  return { heavy, high, low };
}
