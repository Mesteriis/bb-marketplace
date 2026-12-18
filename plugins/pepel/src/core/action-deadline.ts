/**
 * A deadline for one UI action: a call that never settles must not keep the controls disabled.
 * The timer is a dependency so the deadline can be tested without waiting. Pure; no host code.
 */

/** How long the popover waits for an answer before it gives up. */
export const ACTION_DEADLINE_MS = 15_000;

/** The error line shown when the deadline passes. */
export const NO_ANSWER = "No answer from Makosh Pepel; try again";

export interface DeadlineTimer {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface DeadlineHandlers<T> {
  onResult(value: T): void;
  onError(message: string): void;
  /** Once, after the result, the error or the deadline. */
  onDone(): void;
}

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Runs `call`; whichever comes first (its answer, its failure, the deadline) is reported and the rest is ignored. */
export function runWithDeadline<T>(call: () => Promise<T>, ms: number, timer: DeadlineTimer, handlers: DeadlineHandlers<T>): void {
  let over = false;
  const finish = (report: () => void) => {
    if (over) return;
    over = true;
    timer.clear(handle);
    try {
      report();
    } finally {
      handlers.onDone();
    }
  };
  const handle = timer.set(() => finish(() => handlers.onError(NO_ANSWER)), ms);
  let promise: Promise<T>;
  try {
    promise = call();
  } catch (cause) {
    finish(() => handlers.onError(messageOf(cause)));
    return;
  }
  promise.then(
    (value) => finish(() => handlers.onResult(value)),
    (cause: unknown) => finish(() => handlers.onError(messageOf(cause))),
  );
}
