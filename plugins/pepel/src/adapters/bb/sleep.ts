/** A sleep that ends early on an abort signal or on demand; the sampler loop waits with it. */

/**
 * Resolves when `ms` elapses or `signal` aborts, whichever comes first.
 * `onWake`, if given, receives a function that ends the sleep early.
 */
export function sleep(ms: number, signal: AbortSignal, onWake?: (wake: () => void) => void): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
    onWake?.(done);
  });
}
