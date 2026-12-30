// Напоминания надзора в очереди (живой прогон T1575): ещё не ушедшее напоминание о том, что уже сделано, не отправляется.
import { cancelInTx, type OutboxState } from "./outbox.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const PREFIX = "watch.remind:";

export type ManualAttention = "silent" | "failed";
export const manualAttentionKey = (attempt: string): string => `watch:manual:${attempt}`;
export const reminderIdleKey = (attempt: string): string => `watch:idle:${attempt}`;
const DELIVERY = "watch:manual-delivered:";
export const manualDeliveryKey = (id: string): string => DELIVERY + id;

export function latestReminder(reader: SqlReader, attempt: string) {
  const prefix = `${PREFIX}${attempt}:`;
  return reader.get<{ id: string; state: OutboxState; created_at: number; updated_at: number; delivered_at: number | null }>(
    "SELECT o.id, o.state, o.created_at, o.updated_at, CAST(m.value AS INTEGER) AS delivered_at FROM outbox o " +
    "LEFT JOIN meta m ON m.key = ? || o.id " +
    "WHERE o.dedupe_key >= ? AND o.dedupe_key < ? ORDER BY o.rowid DESC LIMIT 1", [DELIVERY, prefix, `${PREFIX}${attempt};`],
  );
}

export function resetManualWatch(tx: Tx, task: string, attempt: string, now: number): void {
  tx.run("DELETE FROM meta WHERE key IN (?, ?)", [reminderIdleKey(attempt), manualAttentionKey(attempt)]);
  cancelReminders(tx, task, now);
}

/** Успевает сбросить часы и снять очередь, даже если пауза прошла между двумя тактами. */
export function pauseManualWatch(tx: Tx, scope: "task" | "campaign", id: string, now: number): void {
  const column = scope === "task" ? "t.id" : "t.campaign_id";
  const work = tx.all<{ task: string; attempt: string }>(
    `SELECT t.id AS task, t.current_attempt_id AS attempt FROM task t WHERE ${column} = ? AND t.phase = 'work'
     AND t.current_attempt_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pipeline_card c WHERE c.task_id = t.id)`, [id],
  );
  for (const { task, attempt } of work) resetManualWatch(tx, task, attempt, now);
}

/** Видимый владельцу исход надзора за отдельной попыткой. */
export function manualAttention(reader: SqlReader, attempt: string): ManualAttention | undefined {
  const found = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [manualAttentionKey(attempt)])?.value;
  return found === "silent" || found === "failed" ? found : undefined;
}

/** Ключ намерения: напоминание узнаётся по попытке, которой оно адресовано. */
export const reminderKey = (attemptId: string, id: string): string => `${PREFIX}${attemptId}:${id}`;

/** По ключу намерения: это напоминание надзора. */
export const isReminderKey = (dedupeKey: string): boolean => dedupeKey.startsWith(PREFIX);

/** Намерение — напоминание надзора. */
export const isReminder = (reader: SqlReader, outboxId: string): boolean =>
  reader.get("SELECT 1 AS x FROM outbox WHERE id = ? AND substr(dedupe_key, 1, length(?)) = ?", [outboxId, PREFIX, PREFIX]) !== undefined;

/** Учитывается перед вызовом хоста и при сверке, которая может вернуть письмо в очередь. */
export const isPausedManualReminder = (reader: SqlReader, outboxId: string): boolean => reader.get(
  `SELECT 1 FROM outbox o JOIN task t
     JOIN execution_attempt a ON a.id = t.current_attempt_id
     JOIN campaign c ON c.id = t.campaign_id
   WHERE o.id = ? AND substr(o.dedupe_key, 1, length(?) + length(a.id) + 1) = ? || a.id || ':'
     AND (t.availability = 'paused' OR c.state = 'paused')
     AND NOT EXISTS (SELECT 1 FROM pipeline_card card WHERE card.task_id = t.id)`,
  [outboxId, PREFIX, PREFIX],
) !== undefined;

/** Работа задачи сдана: её напоминания, ещё лежащие в очереди, отменяются. */
export function cancelReminders(tx: Tx, taskId: string, now: number): void {
  const pending = tx.all<{ id: string }>(
    "SELECT o.id AS id FROM outbox o JOIN execution_attempt a ON substr(o.dedupe_key, 1, length(?) + length(a.id) + 1) = ? || a.id || ':' WHERE a.task_id = ? AND o.state = 'pending'",
    [PREFIX, PREFIX, taskId],
  );
  for (const { id } of pending) cancelInTx(tx, id, { now, error: "work_submitted" });
}
