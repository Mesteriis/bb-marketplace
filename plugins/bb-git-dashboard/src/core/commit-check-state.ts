// The state of the commit check in a form: being read, ready, or failed with a reason and a retry. No I/O.
import type { GitResult } from "./git.ts";

type Check = NonNullable<GitResult["check"]>;
export type CheckState = {status: "reading"} | {status: "ready"; check: Check} | {status: "failed"; reason: string};
export type CheckEvent = {kind: "start"} | {kind: "ok"; check: Check | undefined} | {kind: "fail"; reason: string};

/** `start` is both the first read and a retry. An answer that carries no check is a failure: the form never waits on it silently. */
export function checkReducer(_state: CheckState, event: CheckEvent): CheckState {
  if (event.kind === "start") return {status: "reading"};
  if (event.kind === "fail") return {status: "failed", reason: event.reason};
  return event.check ? {status: "ready", check: event.check} : {status: "failed", reason: "NO_CHECK"};
}

export const failureReason = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);
