import { putMeta } from "./meta.ts";
import type { Tx } from "./unit-of-work.ts";
import type { SqlReader } from "./sql-port.ts";

export const RETIRED_CARD = "(a.id IS NOT t.current_attempt_id OR t.phase IN ('cancelled','archived','accepted') OR r.state IN ('stopped','done'))";
const ABSENCE_EVENTS = `FROM event e JOIN json_each(e.entity_refs_json) ref
    WHERE e.correlation_id = d.correlation_id AND e.action = 'dispatch.absent_confirmed'
      AND json_extract(ref.value,'$.type') = 'remote_dispatch' AND json_extract(ref.value,'$.id') = d.dispatch_id`;
export const CARD_ABSENCE = `EXISTS (SELECT 1 ${ABSENCE_EVENTS})`;
export const CARD_RETIRED_AT = `MAX(a.updated_at, COALESCE((SELECT MIN(e.source_ts) ${ABSENCE_EVENTS}), a.updated_at))`;

export function retiredCardSince(reader: SqlReader, attempt: string): number | undefined {
  return reader.get<{ since: number }>(`SELECT ${CARD_RETIRED_AT} AS since FROM execution_attempt a JOIN task t ON t.id = a.task_id
    JOIN remote_dispatch d ON d.attempt_id = a.id AND d.side = 'executor'
    JOIN pipeline_card c ON c.task_id = t.id LEFT JOIN pipeline_run r ON r.campaign_id = c.campaign_id
    WHERE a.id = ? AND ${RETIRED_CARD}`, [attempt])?.since;
}

export function confirmedCardAbsence(reader: SqlReader, dispatchId: string): boolean {
  return reader.get(`SELECT 1 FROM remote_dispatch d WHERE d.dispatch_id = ? AND ${CARD_ABSENCE}`, [dispatchId]) !== undefined;
}

/** Ревизия карточки могла отстать от привязки. Кнопка с прежним вопросом уже не распоряжается попыткой. */
export function launchWaitHasThread(reader: SqlReader, taskId: string): boolean {
  return reader.get(`
    SELECT 1 FROM pipeline_card c JOIN pipeline_card shown ON shown.task_id = COALESCE(c.subject_task_id, c.task_id)
    JOIN task t ON t.id = c.task_id JOIN execution_attempt a ON a.id = t.current_attempt_id
    WHERE c.task_id = ? AND (a.thread_id IS NOT NULL OR EXISTS (SELECT 1 FROM remote_dispatch d WHERE d.attempt_id = a.id AND d.thread_id IS NOT NULL))
      AND a.execution_state IN ('dispatching','running','awaiting_input','unknown')
      AND shown.wait_reason = 'thread_failed'
      AND COALESCE(json_extract(shown.wait_params_json,'$.task'), shown.task_id) = c.task_id
      AND (json_extract(shown.wait_params_json,'$.launch_issue') IS NOT NULL
        OR json_extract(shown.wait_params_json,'$.text') = 'Исход пуска неизвестен: сверка тред не нашла')`, [taskId]) !== undefined;
}

export const priorLaunchKey = (attempt: string): string => `dispatch_retry_from:${attempt}`;

export function rememberRetrySource(tx: Tx, from: string, to: string, now: number): void {
  const row = tx.get<{ id: string }>("SELECT dispatch_id AS id FROM remote_dispatch WHERE attempt_id = ? AND state = 'unknown' AND side = 'executor'", [from]);
  const source = row?.id ?? tx.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [priorLaunchKey(from)])?.value;
  if (source !== undefined) putMeta(tx, priorLaunchKey(to), source, { now, createdBy: "pipeline" });
}
