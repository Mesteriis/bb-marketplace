import { act, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";

/**
 * Holds only the connection status poll, a real timer of `milliseconds` (app.tsx, embed-overlay.tsx),
 * so a test fires the next poll instead of spending its time limit waiting for it. Testing Library
 * itself waits on real timers. A changed poll period makes `next` fail rather than pass unheld.
 */
export function holdStatusPolls(milliseconds: number) {
  const real = globalThis.setTimeout;
  const held: (() => void)[] = [];
  const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, delay?: number) =>
    delay === milliseconds ? (held.push(run), 0) : real(run, delay)) as typeof setTimeout);
  return {
    async next() {
      await waitFor(() => expect(held.length).toBeGreaterThan(0));
      await act(async () => { held.splice(0).forEach((run) => run()); });
    },
    restore: () => spy.mockRestore(),
  };
}

/**
 * Fires the plugin's own real timers of exactly these periods at once: debounces and retry
 * pauses that a test would otherwise sit through. `restore` fails when a period never came
 * up, so a changed period in the code does not pass unnoticed.
 */
export function skipTimers(...periods: number[]) {
  const real = globalThis.setTimeout;
  const seen = new Set<number>();
  const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, delay?: number) => {
    if (delay === undefined || !periods.includes(delay)) return real(run, delay);
    seen.add(delay);
    return real(run, 0);
  }) as typeof setTimeout);
  return () => {
    spy.mockRestore();
    expect([...seen].sort()).toEqual([...periods].sort());
  };
}
