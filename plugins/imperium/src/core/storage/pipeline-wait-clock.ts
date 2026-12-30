import { putMeta } from "./meta.ts";
import { touchRun } from "./pipeline-seq.ts";
import { cardMark, noteCardWait } from "./pipeline-wait-events.ts";
import { hasOpenProductQuestion } from "./product-question-read.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

interface WaitClock { readonly deadline_at: number | null; readonly paused_at: number | null }

/** Один интервал на объединение причин ожидания. */
export function deadlineAfterWait({ deadline_at, paused_at }: WaitClock, now: number): number | null {
  return deadline_at === null || paused_at === null ? deadline_at : deadline_at + Math.max(0, now - paused_at);
}

export const OUTSIDE_SEAT_PREFIX = "pipeline:outside-seat-wait:";
const outsideSeatKey = (runId: string) => OUTSIDE_SEAT_PREFIX + runId;
export const outsideSeatWaiting = (reader: SqlReader, runId: string): boolean =>
  reader.get("SELECT 1 FROM meta WHERE key=?", [outsideSeatKey(runId)]) !== undefined;

export const pipelineWaitHeld = (reader: SqlReader, runId: string): boolean =>
  outsideSeatWaiting(reader, runId) || hasOpenProductQuestion(reader, runId);

/** При открытии вопрос уже записан, но ссылка на него ещё может добавляться в той же транзакции. */
function syncWaitClock(tx: Tx, runId: string, now: number, opening = false): boolean {
  const run = tx.get<WaitClock & { state: string }>("SELECT state,deadline_at,paused_at FROM pipeline_run WHERE campaign_id=?", [runId]);
  if (run?.state !== "running") return false;
  const waiting = opening || pipelineWaitHeld(tx, runId);
  if (waiting === (run.paused_at !== null)) return false;
  tx.run("UPDATE pipeline_run SET paused_at=?,deadline_at=? WHERE campaign_id=?",
    [waiting ? now : null, waiting ? run.deadline_at : deadlineAfterWait(run, now), runId]);
  return true;
}

export function noteOutsideSeatWait(tx: Tx, runId: string, waiting: boolean, now: number): void {
  if (waiting !== outsideSeatWaiting(tx, runId)) {
    if (waiting) putMeta(tx, outsideSeatKey(runId), "1", { now, createdBy: "pipeline" });
    else tx.run("DELETE FROM meta WHERE key=?", [outsideSeatKey(runId)]);
  }
  if (syncWaitClock(tx, runId, now)) touchRun(tx, runId);
}

export function noteProductWait(tx: Tx, runId: string, opening: boolean, now: number): void {
  if (!opening) clearLegacyProductWaits(tx, runId, now);
  syncWaitClock(tx, runId, now, opening);
  touchRun(tx, runId);
}

/** Старые записи могли хранить отдельное ожидание на карточке. */
export function clearLegacyProductWaits(tx: Tx, runId: string, now: number): void {
  const cards = tx.all<{ task_id: string }>(`SELECT task_id FROM pipeline_card WHERE campaign_id=? AND wait_reason='reconcile_question'
    AND CASE WHEN json_valid(wait_params_json) THEN json_extract(wait_params_json,'$.productChoice') END=1`, [runId]);
  for (const { task_id } of cards) {
    const before = cardMark(tx, task_id);
    tx.run(`UPDATE pipeline_card SET asked_round=NULL,wait_reason=NULL,wait_since=NULL,wait_params_json=NULL,
      rev=rev+1,updated_at=? WHERE task_id=?`, [now, task_id]);
    noteCardWait(tx, task_id, before, now);
  }
  if (cards.length) touchRun(tx, runId);
}
