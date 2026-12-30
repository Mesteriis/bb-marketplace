import { isSuccess, type ExecutionState, type TaskPhase } from "./vocab.ts";

/** Сданного автора проверяют, а закрытая карточка уже не запускается. */
export function launchPhase(phase: TaskPhase, reviewer: boolean): boolean {
  return !isSuccess(phase) && phase !== "archived" && phase !== "cancelled" && (reviewer || phase !== "review");
}

export const UNSENT_LAUNCH_STATE = "queued";

export const launchAttempt = (attempt: ExecutionState | null, sent: boolean): boolean =>
  attempt === null || (attempt === UNSENT_LAUNCH_STATE && !sent);
