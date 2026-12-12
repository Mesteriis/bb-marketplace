// «Данные изменились в фоне» (docs/specs/2026-12-12-speed-and-background-design.md, P2): the server's signal after
// background work, as a count the open screens follow. The first signal is heard at once; those that come within the
// next two seconds are heard as one when they end — a burst of jobs is one more read, not one per job.
export const liveQuietMs = 2000;

export function createLive(timers: { after(run: () => void, ms: number): void } = { after: (run, ms) => { setTimeout(run, ms); } }) {
  const listeners = new Set<() => void>();
  let revision = 0;
  let quiet = false;
  let waiting = false;
  function tell() {
    revision++;
    quiet = true;
    timers.after(() => {
      quiet = false;
      if (!waiting) return;
      waiting = false;
      tell();
    }, liveQuietMs);
    for (const listener of listeners) listener();
  }
  return {
    signal() {
      if (quiet) waiting = true;
      else tell();
    },
    revision: () => revision,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** The plugin's one count: the page hears BB's signal (`useLiveSignals`), the screens that only read follow it. */
export const live = createLive();
