// How long Ledger's calls take, by name: a slow one is found by its name instead of being guessed. Names and times
// only — never what a call was given or what it answered.
export interface CallTiming {
  name: string; count: number; totalMs: number; maxMs: number; lastMs: number;
  /** When the last call ended (ISO). */
  lastAt: string;
  failed: number;
}

/** A call of this length or longer is said in the plugin's log. */
export const slowCallMs = 1000;

export function createTimings() {
  const rows = new Map<string, CallTiming>();
  return {
    record(name: string, ms: number, at: string, failed: boolean) {
      const whole = Math.round(ms);
      const row = rows.get(name) ?? { name, count: 0, totalMs: 0, maxMs: 0, lastMs: 0, lastAt: at, failed: 0 };
      rows.set(name, { name, count: row.count + 1, totalMs: row.totalMs + whole, maxMs: Math.max(row.maxMs, whole), lastMs: whole, lastAt: at,
        failed: row.failed + (failed ? 1 : 0) });
    },
    /** From the longest call down; equal ones by name. */
    list(): CallTiming[] {
      return [...rows.values()].sort((a, b) => b.maxMs - a.maxMs || a.name.localeCompare(b.name));
    },
  };
}
