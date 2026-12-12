// The warming of the read caches (the cashflow, the tax deadlines, the forecast): after the plugin starts, after
// background work changed the data and when the day turns, so the first «Обзор» of the day does not wait for the count.
// Reads only: the steps are the services' own reads, which write nothing.
export type WarmDeps = {
  steps: readonly (() => Promise<unknown>)[];
  /** Gives the turn to the requests waiting between two steps. */
  pause(): Promise<void>;
  warn(message: string): void;
};

/** One warming at a time: asked for while it runs, it is the same one. Never rejects. */
export function createWarmer(deps: WarmDeps) {
  let running: Promise<void> | undefined;
  async function perform() {
    for (const [index, step] of deps.steps.entries()) {
      try {
        await step();
      } catch {
        // The step's own words may hold the owner's data: the log gets the step's number.
        deps.warn(`Прогрев Ledger: шаг ${String(index + 1)} не выполнен.`);
      }
      await deps.pause();
    }
  }
  return function warm(): Promise<void> {
    return running ??= perform().finally(() => { running = undefined; });
  };
}
