import { retiredCardSince } from "../../storage/uncertain-card-launch.ts";
import { originOf } from "../../storage/intent-origin.ts";
import type { OutboxRow } from "../../storage/outbox.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { metaDelete, metaSet } from "./meta-marks.ts";
import { askBindingConflict, raiseQuestion, readDispatch, type DispatchDeps, type DispatchRow } from "./registry.ts";
import { queueStop } from "../pipeline/requeue.ts";
import { finishReadRecovery } from "./read-failures.ts";

export const CARD_SEEK_FAST_MS = 15_000;
export const CARD_SEEK_FAST_FOR_MS = 600_000;
// Если событие создания пропущено, тред найдёт ближайший завершившийся обход.
export const CARD_SEEK_SLOW_MS = 25_000;
export const CARD_SEEK_FOR_MS = 86_400_000;
export const CARD_DECISION_LIMIT_MS = 180_000;

type BindingDeps = Pick<DispatchDeps, "uow" | "clock" | "nodeId" | "newId" | "createdBy">;

function otherThreadOwner(tx: Tx, thread: string, attempt: string | null, campaign: string | null) {
  return tx.get<{ task: string | null; attempt: string | null }>(`
    SELECT task_id AS task, id AS attempt FROM execution_attempt WHERE thread_id = ? AND id IS NOT ?
    UNION ALL SELECT a.task_id, d.attempt_id FROM remote_dispatch d JOIN execution_attempt a ON a.id = d.attempt_id WHERE d.thread_id = ? AND d.attempt_id IS NOT ?
    UNION ALL SELECT (SELECT task_id FROM pipeline_card WHERE campaign_id = r.campaign_id LIMIT 1), NULL FROM pipeline_run r
      WHERE r.main_thread = ? AND r.campaign_id IS NOT ?
    UNION ALL SELECT (SELECT task_id FROM pipeline_card WHERE campaign_id = s.campaign_id LIMIT 1), NULL FROM coordinator_session s
      WHERE s.thread_id = ? AND s.campaign_id IS NOT ? LIMIT 1`, [thread, attempt, thread, attempt, thread, campaign, thread, campaign]);
}

export function conflictingThreadOwner(tx: Tx, deps: BindingDeps, row: DispatchRow, threadId: string): boolean {
  if (!otherThreadOwner(tx, threadId, row.attempt_id, null)) return false;
  const text = "orchestration.late_thread_ownership";
  if (tx.get("SELECT 1 FROM outbox WHERE dedupe_key = ?", [`dispatch:spawn:${row.dispatch_id}`])) {
    askBindingConflict(tx, deps, row, text, [{ node_id: deps.nodeId, thread_id: threadId, verdict: "owned", deleted: false }]);
  } else {
    const attempt = tx.get<{ task: string }>("SELECT task_id AS task FROM execution_attempt WHERE id = ?", [row.attempt_id]);
    if (attempt) raiseQuestion(tx, deps, { key: `binding_conflict:${row.dispatch_id}`, taskId: attempt.task,
      code: "dispatch.binding_conflict", text, detail: { dispatchId: row.dispatch_id, threadId } });
  }
  return true;
}

/** Проверяет фактическую принадлежность прямо перед выдачей автоматической остановки или её парного архива. */
export function refuseAutomaticStop(tx: Tx, deps: DispatchDeps, intent: OutboxRow, thread: string): boolean {
  const origin = originOf(tx, intent.id);
  if (typeof origin === "object" && "command_id" in origin && origin.subject_kind === "user") return false;
  const key = intent.dedupeKey;
  const watch = key.startsWith("watch.stop:") ? intent.correlationId ?? key.slice("watch.stop:".length).split(":")[0] : null;
  const revived = key.startsWith("attempt.revived:") ? key.split(":")[1] : undefined;
  const ref = (intent.payload as { ref?: { attempt_id?: string } } | undefined)?.ref?.attempt_id;
  const main = typeof origin === "object" && "step" in origin && origin.step.startsWith("main_thread:")
    ? origin.step.slice("main_thread:".length) : null;
  if (typeof origin !== "object" && watch === null && revived === undefined && !key.startsWith("dispatch:stop:") && !key.startsWith("dispatch:archive:")) return false;
  const attempt = watch ?? revived ?? ref ?? null;
  const id = tx.get<{ id: string }>(`SELECT dispatch_id AS id FROM remote_dispatch WHERE side = 'executor'
    AND (attempt_id = ? OR ? IN ('dispatch:stop:' || dispatch_id, 'dispatch:stop:' || dispatch_id || ':' || ?,
      'dispatch:archive:' || dispatch_id || ':' || ?))`, [attempt, key, thread, thread])?.id;
  const row = id === undefined ? undefined : readDispatch(tx, id);
  if (row !== undefined) return conflictingThreadOwner(tx, deps, row, thread);
  // Старое намерение без записанного происхождения и привязки не доказывает, что остановку выбрал Империум.
  if (typeof origin !== "object" && attempt === null && main === null) return false;
  const owner = otherThreadOwner(tx, thread, attempt, main);
  if (owner === undefined) return false;
  const task = owner.task ?? tx.get<{ id: string }>("SELECT task_id AS id FROM execution_attempt WHERE id = ?", [attempt])?.id;
  if (task !== undefined && task !== null) raiseQuestion(tx, deps, {
    key: `binding_conflict:${intent.id}`, taskId: task, code: "dispatch.binding_conflict",
    text: "orchestration.late_thread_ownership", detail: { threadId: thread },
  });
  return true;
}

export function stopLateCardThread(tx: Tx, row: DispatchRow, thread: { nodeId: string; threadId: string }, now: number): boolean {
  if (retiredCardSince(tx, row.attempt_id) === undefined) return false;
  queueStop(tx, { attempt: row.attempt_id, node: thread.nodeId, thread: thread.threadId }, now);
  return true;
}

export function cardBindingEffects(deps: BindingDeps): Pick<DispatchDeps, "onBound" | "refuseBinding"> {
  return {
    refuseBinding: (tx, row, threadId) => retiredCardSince(tx, row.attempt_id) !== undefined && conflictingThreadOwner(tx, deps, row, threadId),
    onBound(tx, row, thread, now) {
      forgetCardAbsence(tx, row.dispatch_id);
      finishReadRecovery(tx, deps, row);
      return stopLateCardThread(tx, row, thread, now);
    },
  };
}

const absenceKey = (dispatchId: string): string => `dispatch_card_absence:${dispatchId}`;
export function forgetCardAbsence(tx: Tx, dispatchId: string): void {
  metaDelete(tx, absenceKey(dispatchId));
}

/** Отметка будит надзор. Право на выдачу проверяется отдельно у вызова хоста. */
export function recordCardAbsence(tx: Tx, deps: DispatchDeps, row: DispatchRow, now: number): void {
  metaSet(tx, absenceKey(row.dispatch_id), "1", now, deps.createdBy);
}
