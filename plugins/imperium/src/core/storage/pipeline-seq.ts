import type { Tx } from "./unit-of-work.ts";

/** Номер изменения общий для конвейеров и заявок. По нему окно читает `view.changes`. */
const DELETION_SEQ_KEY = "pipeline:deletion-seq";
export const DELETION_SEQ = `COALESCE((SELECT CAST(value AS INTEGER) FROM meta WHERE key='${DELETION_SEQ_KEY}'), 0)`;
export const LATEST_PIPELINE_SEQ = `max(COALESCE((SELECT max(seq) FROM pipeline), 0),
  COALESCE((SELECT max(seq) FROM pipeline_run), 0), ${DELETION_SEQ})`;
export const NEXT_SEQ = `(${LATEST_PIPELINE_SEQ} + 1)`;

export function markRunDeletion(tx: Tx, now: number, actor: string): void {
  tx.run(`INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES (?,${NEXT_SEQ},?,?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`, [DELETION_SEQ_KEY, now, now, actor]);
}

/** Изменилась другая запись заявки. Окно её перечитает, ревизия самой заявки не меняется. */
export function touchRun(tx: Tx, campaignId: string): void {
  tx.run(`UPDATE pipeline_run SET seq = ${NEXT_SEQ} WHERE campaign_id = ?`, [campaignId]);
}
