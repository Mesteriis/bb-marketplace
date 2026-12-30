export type DispatcherCause = "pass_hung" | "pass_failed" | "pass_missing" | "commands" | "signals" | "storage" | "bb";
export type ProbeState = "unknown" | "ok" | "unavailable" | "read_only";

export interface DispatcherWork {
  readonly runnable: number;
  readonly owner: number;
  readonly seat: number;
  readonly limit: number;
  readonly paused: number;
  readonly stalled: number;
}

export interface DispatcherHealth {
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
  readonly running: boolean;
  readonly failed: boolean;
  readonly storage: ProbeState;
  readonly bb: ProbeState;
  readonly work: DispatcherWork | null;
  readonly commandsSince: number | null;
  readonly signalsSince: number | null;
  readonly alert: { readonly cause: DispatcherCause; readonly since: number; readonly minutes: number } | null;
}
