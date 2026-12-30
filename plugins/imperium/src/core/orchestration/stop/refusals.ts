// P3D-05e: определённый отказ хоста на остановку — запись в журнал и чтение для состояния. Текста ошибки хоста здесь нет:
// только код из закрытого перечня адаптера.
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { RETURNED, returnedSql, returnedStopping, type Target } from "./address.ts";
import { marker } from "./delivery.ts";
import { stopProven } from "../dispatch/current-work.ts";

export interface RefusedStop {
  readonly attempt_id: string;
  readonly code: string;
  readonly at: number;
}

export function recordRefusal(tx: Tx, a: Target, origin: string, now: number, outboxId: string, code: string): void {
  marker(tx, a, origin, now, "stop.refused", outboxId, { attempt_id: a.attempt_id, outbox_id: outboxId, code });
}

/** Код отказа этой строки остановки; нет события — отказ не был определённым. */
export function refusalOf(reader: SqlReader, outboxId: string): string | undefined {
  return reader.get<{ code: string }>(
    "SELECT json_extract(payload_json,'$.code') AS code FROM event WHERE action='stop.refused' AND correlation_id=?", [outboxId],
  )?.code;
}

/** Открытые попытки — текущие и прежние попытки возврата, — чья последняя остановка отказана и не повторена. */
export function refusedStops(reader: SqlReader): readonly RefusedStop[] {
  return reader.all<RefusedStop>(
    `SELECT a.id AS attempt_id, json_extract(e.payload_json,'$.code') AS code, e.received_ts AS at
     FROM event e JOIN outbox o ON o.id = e.correlation_id
     JOIN execution_attempt a ON a.id = CASE WHEN json_valid(e.payload_json) THEN json_extract(e.payload_json,'$.attempt_id') END
     JOIN task t ON t.id = a.task_id AND (t.current_attempt_id = a.id OR ${returnedSql("a.id")})
     WHERE e.action = 'stop.refused' AND a.execution_state NOT IN ('stopped','finished','failed_agent','failed_infra','superseded')
       AND NOT EXISTS (SELECT 1 FROM outbox n WHERE n.rowid > o.rowid AND n.kind = 'thread.stop'
         AND CASE WHEN typeof(n.payload_json) = 'text' AND json_valid(n.payload_json) THEN json_extract(n.payload_json,'$.ref.attempt_id') END = a.id)
     ORDER BY e.seq`,
  );
}

/** Дольше этого остановка прежнего треда уже не «идёт»: сказано, что BB его не остановил (T1552). */
const STOP_OVERDUE_MS = 2 * 60_000;

export interface PreviousStop {
  readonly attemptId: string;
  readonly threadId: string;
  readonly refused: boolean;
  readonly overdue: boolean;
}

/** Прежний тред возврата, ещё не подтверждённый остановленным, и как идёт его остановка (D1212). */
export function previousThread(reader: SqlReader, taskId: string, now: number): PreviousStop | null {
  const found = returnedStopping(reader, taskId);
  if (found === undefined) return null;
  const since = reader.get<{ at: number }>(
    `SELECT max(source_ts) AS at FROM event WHERE action = '${RETURNED}' AND json_extract(payload_json, '$.attempt_id') = ?`, [found.id])!.at;
  return {
    attemptId: found.id, threadId: found.threadId,
    refused: refusedStops(reader).some((stop) => stop.attempt_id === found.id), overdue: now - since > STOP_OVERDUE_MS,
  };
}

/** Отказана ли остановка текущей попытки задачи и не повторена: это читает вкладка «Задача» (D1047). */
export function stopRefused(reader: SqlReader, taskId: string): boolean {
  const attempt = reader.get<{ id: string | null }>("SELECT current_attempt_id AS id FROM task WHERE id = ?", [taskId])?.id;
  return refusedStops(reader).some((stop) => stop.attempt_id === attempt);
}

/**
 * Доказана ли остановка этой попытки: подтверждение хоста, участника либо сверки при её fence. Состояния `stopped` мало —
 * при чужой модели оно ставится до ответа хоста (D1047, D1121).
 */
export function stopConfirmed(reader: SqlReader, attemptId: string): boolean {
  const current = reader.get<{ attempt_id: string; fence_epoch: number; fence_attempt: number }>(
    "SELECT id AS attempt_id, fence_epoch, fence_attempt FROM execution_attempt WHERE id = ?", [attemptId],
  );
  return current !== undefined && stopProven(reader, current);
}
