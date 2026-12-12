// Background work that changed the data tells the open screen (docs/specs/2026-12-12-speed-and-background-design.md,
// P2): the caches are warmed first, so the screen's read finds them counted, then one signal goes out. The signal
// carries the job's name only — every connected client of BB receives it.
export type ChangeSignalDeps = {
  /** The data's version (`dataVersion`). */
  version(): string;
  /** Never rejects. */
  warm(): Promise<void>;
  publish(source: string): void;
};

/** Around a schedule's job: the job as it is; if the data's version moved, the warming and the signal after it. */
export function changeSignal(deps: ChangeSignalDeps) {
  return async function around(name: string, job: () => void | Promise<void>): Promise<void> {
    const before = deps.version();
    try {
      await job();
    } finally {
      if (deps.version() !== before) {
        await deps.warm().catch(() => undefined);
        deps.publish(name);
      }
    }
  };
}
