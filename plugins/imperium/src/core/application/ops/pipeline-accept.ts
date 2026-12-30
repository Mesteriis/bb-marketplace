// К8 (T1575, contract.md «Команды»): чем отвечать на исход «влить итог». Отказ слияния заявку не закрывает: она остаётся на
// приёмке, причина и файлы отдаются окну и пишутся в журнал отказом команды.
import type { AdapterError } from "../../ports/errors.ts";
import type { ResultOutcome } from "../../ports/request-branch.ts";
import { operationError } from "../errors.ts";
import type { ErrorParams, ResultError } from "../result.ts";

const REFUSALS = {
  dirty: "merge_dirty", busy: "merge_busy", conflict: "merge_conflict", merge_filter_required: "merge_filter_required", incomplete: "merge_incomplete",
} as const;

export interface Accepted {
  readonly result: "merged" | "branch_kept";
  readonly hooks_skipped: boolean;
  /** Кто записан автором слияния; пусто — влил не плагин. */
  readonly author: string;
}

export const BRANCH_KEPT: Accepted = { result: "branch_kept", hooks_skipped: false, author: "" };

/** `head` — нынешняя вершина ветки: её владелец увидит после «итог изменился». */
export type Settled = { readonly accepted: Accepted } | { readonly refused: ResultError; readonly head?: string };

export const hostUnavailable = (): ResultError => operationError("host_unavailable", {}, { retryable: true });

export const shownChanged = (head: string): Settled => ({ refused: operationError("result_shown_changed"), head });

export const branchMissing = (): Settled => ({ refused: operationError("request_branch_missing") });

export function settled(outcome: ResultOutcome): Settled {
  if (outcome.outcome === "merged" || outcome.outcome === "already") {
    return { accepted: { result: "merged", hooks_skipped: outcome.hooksSkipped, author: outcome.author } };
  }
  if (outcome.outcome === "moved") return shownChanged(outcome.head);
  // Файлы уходят окну списком; тип параметров отказа знает только скаляры.
  const params = "files" in outcome ? { files: outcome.files } : {};
  return { refused: operationError(REFUSALS[outcome.outcome], params as unknown as ErrorParams) };
}

/** Известный отказ адаптера: ничего не слито. Неизвестный исход сюда не приходит. */
export function failedMerge(error: AdapterError): Settled {
  if (error.code !== "AdapterRejected") return { refused: hostUnavailable() };
  return error.originalDetail === "branch_missing" ? branchMissing() : { refused: operationError("merge_failed") };
}
