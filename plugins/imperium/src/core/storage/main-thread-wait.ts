import { putMeta } from "./meta.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const NOTICE_MS = 60_000;
// Старые записи содержат идентификатор главного треда. До его создания здесь хранится причина задержки.
const PREFIX = "main:unread:";
const PREPARATION = ["branch_unavailable", "thread_list_unavailable"] as const;
export type MainPreparationWait = (typeof PREPARATION)[number];
export type MainWait = true | MainPreparationWait;

interface Wait {
  readonly value: string;
  readonly created_at: number;
  readonly updated_at: number;
}

const preparing = (value: string): value is MainPreparationWait =>
  PREPARATION.some((reason) => reason === value);

function continueWait(tx: Tx, key: string, previous: Wait, wait: string, now: number): boolean {
  const overdue = now - previous.created_at > NOTICE_MS;
  const changed = previous.value !== wait;
  if (overdue && (changed || previous.updated_at === previous.created_at)) {
    putMeta(tx, key, wait, { now, createdBy: "pipeline" });
    return true;
  }
  if (changed) tx.run("UPDATE meta SET value = ? WHERE key = ?", [wait, key]);
  return false;
}

/** При смене причины подготовки отсчёт ожидания сохраняется. Возвращает признак изменения для окна. */
export function noteMainWait(tx: Tx, campaignId: string, wait: string | null, now: number): boolean {
  const key = PREFIX + campaignId;
  const previous = tx.get<Wait>("SELECT value, created_at, updated_at FROM meta WHERE key = ?", [key]);
  if (previous !== undefined && wait !== null && (previous.value === wait || (preparing(previous.value) && preparing(wait)))) {
    return continueWait(tx, key, previous, wait, now);
  }
  if (previous !== undefined) tx.run("DELETE FROM meta WHERE key = ?", [key]);
  if (wait !== null) putMeta(tx, key, wait, { now, createdBy: "pipeline" });
  return previous !== undefined && now - previous.created_at > NOTICE_MS;
}

/** Причина принадлежит записанному главному треду либо подготовке, пока записи треда нет. */
export function mainWaits(reader: SqlReader, now: number): ReadonlyMap<string, MainWait> {
  const runs = reader.all<{ id: string; value: string; main_thread: string | null }>(
    "SELECT r.campaign_id AS id, m.value, r.main_thread FROM pipeline_run r JOIN meta m ON m.key = ? || r.campaign_id " +
    "WHERE (m.value = r.main_thread OR (r.main_thread IS NULL AND m.value IN (?, ?))) " +
    "AND r.state IN ('running', 'waiting_owner') AND m.created_at < ?", [PREFIX, ...PREPARATION, now - NOTICE_MS],
  );
  return new Map<string, MainWait>(runs.map(({ id, value, main_thread }) => [id, main_thread === null && preparing(value) ? value : true]));
}
