// The stopwatch around Ledger's calls: the owner's RPC at the one door they all pass (`owner-rpc.ts`) and the runs of
// the schedules. A call of a second or longer is said in the log by its name and time — never with what it was given.
import { createTimings, slowCallMs } from "../../../core/diagnostics/timings.ts";

export type MeasureDeps = {
  /** A clock that only goes forward, in milliseconds. */
  now(): number;
  /** The moment, ISO. */
  clock(): string;
  warn(message: string): void;
};

export function createMeasure(deps: MeasureDeps) {
  const timings = createTimings();
  return {
    /** The call's own answer or failure, with its time kept under `name`. */
    async run<T>(name: string, call: () => T | Promise<T>): Promise<T> {
      const started = deps.now();
      let failed = true;
      try {
        const answer = await call();
        failed = false;
        return answer;
      } finally {
        const ms = deps.now() - started;
        timings.record(name, ms, deps.clock(), failed);
        if (ms >= slowCallMs) deps.warn(`Долгий вызов Ledger: ${name} — ${String(Math.round(ms))} мс.`);
      }
    },
    list: timings.list,
  };
}

export type Measure = ReturnType<typeof createMeasure>;
