// T1552: после просьбы об остановке тред читается сразу и часто, затем реже — не дожидаясь прохода сверки раз в минуту;
// он остаётся для всего, что не подтвердилось за эти две с половиной минуты.
const DELAYS_MS: readonly number[] = [0, 1_000, 2_000, 3_000, 5_000, 5_000, 5_000, 10_000, 10_000, 10_000, 15_000, 15_000, 15_000, 30_000, 30_000];

export interface StopFollowerDeps {
  readonly schedule: (delay: number, run: () => void) => () => void;
  /** Что ещё не подтверждено. */
  readonly pending: () => readonly string[];
  readonly check: (id: string) => Promise<unknown>;
  readonly log: (error: unknown) => void;
}

export function createStopFollower(deps: StopFollowerDeps) {
  let step = 0;
  let cancel: (() => void) | undefined;
  let running = false;
  let stopped = false;

  function arm(): void {
    const delay = DELAYS_MS[step];
    if (stopped || running || cancel !== undefined || delay === undefined) return;
    step += 1;
    cancel = deps.schedule(delay, () => void run());
  }

  async function run(): Promise<void> {
    cancel = undefined;
    running = true;
    let left = true;
    try {
      for (const id of deps.pending()) {
        if (!stopped) await deps.check(id);
      }
      left = deps.pending().length > 0;
    } catch (error) {
      deps.log(error);
    } finally {
      running = false;
    }
    if (left) arm();
  }

  return {
    /** Выдана остановка: ряд пауз начинается заново. */
    wake(): void {
      step = 0;
      cancel?.();
      cancel = undefined;
      arm();
    },
    stop(): void {
      stopped = true;
      cancel?.();
    },
  };
}
