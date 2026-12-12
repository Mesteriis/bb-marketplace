// The client's requests in flight, counted in one place: the shell says «Обновляется…» for any screen without each
// screen keeping a flag of its own (docs/specs/2026-12-12-ui-motion-design.md).
export function createInFlight() {
  const listeners = new Set<() => void>();
  let count = 0;
  function change(by: number) {
    count += by;
    for (const listener of listeners) listener();
  }
  return {
    count: () => count,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** A failed request is over as well. */
    async track<T>(run: () => Promise<T>): Promise<T> {
      change(1);
      try {
        return await run();
      } finally {
        change(-1);
      }
    },
  };
}

export type InFlight = ReturnType<typeof createInFlight>;
