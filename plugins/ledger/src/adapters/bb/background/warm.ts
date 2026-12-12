// The warming of the read caches (the cashflow, the tax deadlines, the forecast): after the plugin starts, after
// background work changed the data and when the day turns, so the first «Обзор» of the day does not wait for the count.
// The steps are the services' own reads: what such a read keeps for itself (a parsed payslip, the labels of new
// operations) the warming keeps too, a little earlier than the owner's first read would. No answer changes.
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

/**
 * The warming after the start as a background service: BB starts it once the plugin is loaded and aborts `signal`
 * when the plugin is unloaded — the delay's timer goes with it, so nothing reads a base that is already closed.
 */
export function startWarm(deps: { delayMs: number; warm(): Promise<void> }) {
  return {
    async start(signal: AbortSignal): Promise<void> {
      if (signal.aborted) return;
      const unloaded = new Promise<void>(resolve => { signal.addEventListener("abort", () => resolve(), { once: true }); });
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([unloaded, new Promise<void>(resolve => { timer = setTimeout(resolve, deps.delayMs); })]);
      clearTimeout(timer);
      if (signal.aborted) return;
      await deps.warm();
      // The service lives as long as the plugin: ending earlier would read as a stop to be restarted.
      await unloaded;
    },
  };
}
