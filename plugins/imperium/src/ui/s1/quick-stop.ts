// T1550: чем останавливается шаг «Новой задачи» и как читается ответ команды.
import { isStoredResult, type ErrorParams } from "../../core/application/result.ts";
import type { RosterAnswer } from "../ports.ts";

export type Failure =
  | { readonly kind: "refused"; readonly code: string; readonly params: ErrorParams }
  /** `lost`: no answer of a sent command — it may have been done. `stuck`: done, and the reads do not show it. */
  /** `executorGone`: the chosen one is not published or is in the archive. `closed`: the task was cancelled or archived elsewhere. */
  | { readonly kind: "lost" | "notSent" | "stuck" | "noProject" | "noModel" | "noPair" | "executorGone" | "closed" };

/** A step that cannot go on; thrown and caught inside the run. */
export class Stopped extends Error {
  constructor(readonly failure: Failure) {
    super(failure.kind);
  }
}
export const stopAt = (failure: Failure): never => {
  throw new Stopped(failure);
};

export const refused = (code: string, params: ErrorParams = {}): Failure => ({ kind: "refused", code, params });

/** The task the answer of a command names; anything but a success stops the run. */
export function doneBy(result: unknown): string {
  if (!isStoredResult(result) || result.status === "unknown") return stopAt({ kind: "lost" });
  if (result.status !== "ok" && result.status !== "accepted_pending") return stopAt(refused(result.error?.code ?? "unknown", result.error?.params));
  return result.entity_refs[0]?.id ?? "";
}

/** The server has said what became of the command: the next one of the same values is a new command. */
export const answered = (answer: RosterAnswer): boolean => answer.ok || (answer.code !== "unknown" && answer.code !== "cancelled");

export function rosterDone(answer: RosterAnswer): string {
  if (answer.ok) return answer.id;
  if (answer.code === "cancelled") return stopAt({ kind: "notSent" });
  return stopAt(answer.code === "unknown" ? { kind: "lost" } : refused(answer.code, answer.params));
}
