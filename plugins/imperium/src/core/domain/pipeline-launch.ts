import { isSuccess, type ExecutionState, type TaskPhase } from "./vocab.ts";

/** Сданного автора проверяют, а закрытая карточка уже не запускается. */
export function launchPhase(phase: TaskPhase, reviewer: boolean): boolean {
  return !isSuccess(phase) && phase !== "archived" && phase !== "cancelled" && (reviewer || phase !== "review");
}

export const FINISH_STARTED_DONE = "finish_started_done";
export const FINISH_STARTED_BLOCKED = "finish_started_blocked";

export const isFinishStartedPause = (reason: string | null): boolean =>
  reason === FINISH_STARTED_DONE || reason === FINISH_STARTED_BLOCKED;

export const UNSENT_LAUNCH_STATE = "queued";

export const launchAttempt = (attempt: ExecutionState | null, sent: boolean): boolean =>
  attempt === null || (attempt === UNSENT_LAUNCH_STATE && !sent);
