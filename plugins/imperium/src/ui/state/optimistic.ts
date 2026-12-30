// Оптимистичные изменения (P4-02): подтверждённый снимок сервера плюс помеченные правки поверх него. Чистые функции.
import type { Result } from "../../core/application/result.ts";
import type { ConnectionInfo } from "../ports.ts";

export interface Snapshot<T> {
  readonly rev: number;
  readonly value: T;
}

export interface Reason {
  /** Catalogue key (ADR-0006 §7); the UI translates it. */
  readonly key: string;
  readonly params: Readonly<Record<string, string | number | boolean | null>>;
}

export interface Rollback {
  readonly id: string;
  readonly reason: Reason;
}

interface Edit<T> {
  readonly id: string;
  readonly baseRev: number;
  readonly apply: (value: T) => T;
  readonly status: "sending" | "accepted" | "confirmed" | "unknown";
  /** Revision that will contain a confirmed edit. */
  readonly newRev?: number;
  readonly reason?: Reason;
}

export interface OptimisticState<T> {
  readonly confirmed: Snapshot<T>;
  readonly edits: readonly Edit<T>[];
  readonly rollbacks: readonly Rollback[];
}

type Answer = Pick<Result, "status" | "new_rev" | "error">;

const KEPT_ROLLBACKS = 20;

export function createOptimistic<T>(confirmed: Snapshot<T>): OptimisticState<T> {
  return { confirmed, edits: [], rollbacks: [] };
}

/** null: no link, so nothing may be written (screens.md §0.2). */
export function beginEdit<T>(state: OptimisticState<T>, edit: { id: string; apply: (value: T) => T }, link: ConnectionInfo | null): OptimisticState<T> | null {
  if (link === null || link.state === "lost") return null;
  return { ...state, edits: [...state.edits, { ...edit, baseRev: state.confirmed.rev, status: "sending" }] };
}

const withRollbacks = (rollbacks: readonly Rollback[], added: readonly Rollback[]): readonly Rollback[] =>
  added.length === 0 ? rollbacks : [...rollbacks, ...added].slice(-KEPT_ROLLBACKS);

const reasonOf = (answer: Answer): Reason => ({ key: answer.error?.i18n_key ?? "error.operation_failed", params: answer.error?.params ?? {} });

const contains = (rev: number, newRev: number | undefined): boolean => newRev !== undefined && rev >= newRev;

/** An edit that stays marked after the answer: saved and awaited, still pending on the server, or unknown. */
function answeredEdit<T>(edit: Edit<T>, answer: Answer): Edit<T> {
  if (answer.status === "unknown") return { ...edit, status: "unknown", reason: reasonOf(answer) };
  const status = answer.status === "ok" ? "confirmed" : "accepted";
  return { ...edit, status, ...(answer.new_rev === undefined ? {} : { newRev: answer.new_rev }) };
}

export function settleEdit<T>(state: OptimisticState<T>, id: string, answer: Answer): OptimisticState<T> {
  const others = state.edits.filter((e) => e.id !== id);
  const edit = state.edits.find((e) => e.id === id);
  // A late success for an edit already rolled back on reconnect: it was saved, so the message is wrong.
  if (edit === undefined) {
    return answer.status === "ok" ? { ...state, rollbacks: state.rollbacks.filter((r) => r.id !== id) } : state;
  }
  if (answer.status === "rejected" || answer.status === "conflict") {
    return { ...state, edits: others, rollbacks: withRollbacks(state.rollbacks, [{ id, reason: reasonOf(answer) }]) };
  }
  if (answer.status === "ok" && contains(state.confirmed.rev, answer.new_rev)) return { ...state, edits: others };
  return { ...state, edits: state.edits.map((e) => (e.id === id ? answeredEdit(edit, answer) : e)) };
}

/** What a new server snapshot does to one edit: keep it marked, drop it, or drop it with a reason. */
function reconcile<T>(edit: Edit<T>, rev: number, reconnected: boolean): "keep" | "drop" | Reason {
  switch (edit.status) {
    case "confirmed":
      return edit.newRev === undefined || rev >= edit.newRev ? "drop" : "keep";
    case "unknown":
      // Nothing tells whose change raised the revision, so the edit never leaves without its reason.
      return edit.reason as Reason;
    case "sending":
      return reconnected && rev > edit.baseRev ? { key: "error.rev_conflict", params: { expected: edit.baseRev, actual: rev } } : "keep";
    default:
      return "keep";
  }
}

/** The server snapshot replaces the confirmed value; `reconnected`: the answer to a pending edit may be lost. */
export function applySnapshot<T>(state: OptimisticState<T>, snapshot: Snapshot<T>, info: { readonly reconnected: boolean }): OptimisticState<T> {
  if (state.edits.length === 0 && snapshot.rev === state.confirmed.rev) return state;
  const edits: Edit<T>[] = [];
  const rolled: Rollback[] = [];
  for (const edit of state.edits) {
    const fate = reconcile(edit, snapshot.rev, info.reconnected);
    if (fate === "keep") edits.push(edit);
    else if (fate !== "drop") rolled.push({ id: edit.id, reason: fate });
  }
  return { confirmed: snapshot, edits, rollbacks: withRollbacks(state.rollbacks, rolled) };
}

/** The value to draw and the ids of the changes in it that the server has not confirmed yet. */
export function visibleOf<T>(state: OptimisticState<T>): { readonly value: T; readonly pending: readonly string[] } {
  return {
    value: state.edits.reduce((value, edit) => edit.apply(value), state.confirmed.value),
    pending: state.edits.map((e) => e.id),
  };
}

export function dismissRollback<T>(state: OptimisticState<T>, id: string): OptimisticState<T> {
  return { ...state, rollbacks: state.rollbacks.filter((r) => r.id !== id) };
}
