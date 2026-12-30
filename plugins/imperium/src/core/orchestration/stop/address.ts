import { LIVE_ASSIGNMENT_STATES, type AssignmentState, type ExecutionState } from "../../domain/vocab.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { CurrentWorkResponse } from "../dispatch/current-work.ts";
export type Target = CurrentWorkResponse & {
  task_id: string; phase: string; node_id: string; thread_id: string | null;
  execution_state: ExecutionState; rev: number; assignment_state: AssignmentState;
  /** 0 — прежняя попытка возврата на доработку: уже не текущая, но её остановка ещё ведётся (T1552-r1). */
  is_current: number;
};

/** Отметка журнала: эту попытку остановил возврат на доработку. */
export const RETURNED = "stop.returned";
export const returnedSql = (attempt: string): string =>
  `EXISTS (SELECT 1 FROM event r WHERE r.action = '${RETURNED}' AND json_extract(r.payload_json, '$.attempt_id') = ${attempt})`;

export const isReturned = (reader: SqlReader, attemptId: string): boolean =>
  reader.get(`SELECT 1 FROM event WHERE action = '${RETURNED}' AND json_extract(payload_json, '$.attempt_id') = ?`, [attemptId]) !== undefined;

/** Тред прежней попытки возврата ещё не подтверждён остановленным: новый пуск этой задачи закрыт. */
export function returnedStopping(reader: SqlReader, taskId: string): { readonly id: string; readonly threadId: string; readonly state: string } | undefined {
  return reader.get<{ id: string; threadId: string; state: string }>(`SELECT a.id AS id, a.thread_id AS threadId, a.execution_state AS state FROM execution_attempt a WHERE a.task_id = ?
    AND a.execution_state NOT IN ('stopped','finished','failed_agent','failed_infra','superseded')
    AND (a.execution_state <> 'lost' OR ${askedSql("a.id")}) AND ${returnedSql("a.id")} LIMIT 1`, [taskId]);
}

/** Просили ли остановить эту попытку: потерянная от просьбы своего состояния не меняет. */
const askedSql = (attempt: string): string =>
  `EXISTS (SELECT 1 FROM event s WHERE s.action = 'stop.requested' AND json_extract(s.payload_json, '$.attempt_id') = ${attempt})`;

/** Ждёт ли задача подтверждения остановки: прежнего треда возврата либо потерянной, которую попросили остановить (T1565). */
export function stopAwaited(reader: SqlReader, taskId: string): boolean {
  return returnedStopping(reader, taskId) !== undefined || reader.get(`SELECT 1 FROM task t JOIN execution_attempt a ON a.id = t.current_attempt_id
    WHERE t.id = ? AND a.execution_state = 'lost' AND ${askedSql("a.id")}`, [taskId]) !== undefined;
}

/** При смене назначения возврат разрешает закончить только остановку точно названной прежней попытки. */
const REASSIGNED_RETURN = `s.state = 'superseded' AND NOT (t.current_attempt_id IS a.id) AND ${returnedSql("a.id")}
  AND EXISTS (SELECT 1 FROM event e JOIN execution_attempt next
    ON next.id = json_extract(e.payload_json, '$.new_attempt_id') AND next.task_id = a.task_id AND next.attempt_no > a.attempt_no
    AND next.assignment_id = json_extract(e.payload_json, '$.assignment_id')
    WHERE e.action = 'review.reject' AND e.result IN ('ok', 'accepted_pending')
      AND json_extract(e.payload_json, '$.previous_attempt_id') = a.id
      AND json_extract(e.payload_json, '$.previous_assignment_id') = s.id)`;

export function current(tx: Tx, id: string) {
  const target = tx.get<Target & { reassigned: number }>(`SELECT a.id AS attempt_id,a.assignment_id,a.task_id,t.phase,a.node_id,a.thread_id,
      a.execution_state,a.rev,a.fence_epoch,a.fence_attempt,s.epoch,s.state AS assignment_state,t.current_attempt_id IS a.id AS is_current,
      CASE WHEN t.current_assignment_id = s.id THEN 0 ELSE 1 END AS reassigned
    FROM execution_attempt a JOIN task t ON t.id=a.task_id AND (t.current_attempt_id=a.id OR ${returnedSql("a.id")})
    JOIN assignment s ON s.id=a.assignment_id AND s.task_id=t.id AND s.assignee_node_id=a.node_id
    WHERE a.id=? AND (a.thread_id IS NULL OR a.thread_node_id=a.node_id)
      AND (t.current_assignment_id = s.id OR (${REASSIGNED_RETURN}))`, [id]);
  if (!target || (!target.reassigned && !LIVE_ASSIGNMENT_STATES.includes(target.assignment_state))) return;
  if (target.phase === "accepted" || target.phase === "archived") return;
  return target;
}
export function binding(a: Target) {
  return { attempt_id: a.attempt_id, assignment_id: a.assignment_id, task_id: a.task_id, epoch: a.epoch,
    fence_epoch: a.fence_epoch, fence_attempt: a.fence_attempt, node_id: a.node_id, thread_id: a.thread_id };
}

export function requirement(a: Target) {
  return { ...binding(a), thread_id:null };
}

export function prefix(a: Target) {
  return "attempt.stop:" + JSON.stringify(requirement(a)).slice(0,-5);
}

type Winner = CurrentWorkResponse & { dispatch_id:string; state:string; thread_id:string; thread_node_id:string };

function agrees(a: Target, w: Winner) {
  return w.state === "bound" && w.thread_node_id === a.node_id && w.thread_id === a.thread_id &&
    w.assignment_id === a.assignment_id && w.epoch === a.epoch &&
    w.fence_epoch === a.fence_epoch && w.fence_attempt === a.fence_attempt;
}

// Реестр выбирает победителя. Номер повторного избрания берётся только из append-only истории.
function generation(tx: Tx, a: Target, winner: Winner) {
  if (!agrees(a,winner)) return;
  const history = tx.all<{seq:number; address:string}>(`SELECT e.seq,json_extract(t.value,'$.id') AS address
    FROM event e JOIN json_each(e.entity_refs_json) t JOIN json_each(e.entity_refs_json) d
    WHERE e.action='dispatch.bound' AND e.result='ok' AND json_extract(t.value,'$.type')='thread'
      AND json_extract(d.value,'$.type')='remote_dispatch' AND json_extract(d.value,'$.id')=? ORDER BY e.seq`,[winner.dispatch_id]);
  const last = history.at(-1);
  if (!last) return "";
  if (last.address !== a.node_id+":"+a.thread_id) return;
  const earlier = history.slice(0,-1).some(row => row.address === last.address);
  return earlier ? ":bound:"+last.seq : "";
}

/**
 * Единственное место правила «кто победитель выдачи» (ADR-0005 §1 п.6, п.6а). Победителя называют записи стороны executor
 * в любом состоянии и привязанные записи любой стороны: каждая обязана подтвердить тот же тред. Строка controller без
 * привязки победителя не называет (bindInTx чужой тред не привязывает). `undefined` — тред не подтверждён, отправки нет;
 * строка — суффикс поколения привязки.
 */
function winnerSuffix(tx: Tx, a: Target) {
  const records = tx.all<Winner>("SELECT * FROM remote_dispatch WHERE attempt_id=? AND (side='executor' OR state='bound')", [a.attempt_id]);
  const suffixes = new Set(records.map(w => generation(tx,a,w)));
  if (suffixes.has(undefined) || suffixes.size > 1) return;
  return [...suffixes][0] ?? "";
}

/** Начало ключей повторных выдач поверх отказа (P3D-05e): ключ остановки и команда. */
export const repeats = (stop: string): string => `${stop}:again:`;

export function keys(tx: Tx, a: Target) {
  if (!a.thread_id?.trim()) return;
  const suffix = winnerSuffix(tx,a);
  if (suffix === undefined) return;
  const base = "attempt.stop:"+JSON.stringify(binding(a));
  const stop = base+suffix;
  const cancel = base+":request_stop:"+a.task_id+suffix;
  // Без записанной смены нельзя вернуться к прежней корреляции после другого адреса. Повтор поверх отказа — тот же адрес.
  if (!suffix && tx.get(`SELECT 1 FROM outbox old JOIN outbox newer ON newer.rowid>old.rowid
    WHERE old.dedupe_key IN (?,?) AND instr(newer.dedupe_key,?)=1 AND newer.dedupe_key NOT IN (?,?) AND instr(newer.dedupe_key,?)<>1`,
    [stop,cancel,prefix(a),stop,cancel,repeats(stop)])) return;
  return {stop,cancel};
}

export function parent(tx: Tx, task: string) {
  return tx.get<{id:string; state:string; attempt:string|null}>(`SELECT o.id,o.state,t.current_attempt_id AS attempt
    FROM outbox o JOIN task t ON t.id=json_extract(CASE WHEN typeof(o.payload_json)='text' AND json_valid(o.payload_json) THEN o.payload_json ELSE '{}' END,'$.task_id')
    WHERE o.kind='request_stop' AND (o.state IN ('pending','unknown') OR (o.state='failed' AND o.last_error='unknown_kind')
      OR (o.state='cancelled' AND o.last_error='expanded_request_stop')) AND o.dedupe_key='request_stop:' || t.id
      AND t.id=? AND t.phase='cancelled' AND t.current_attempt_id IS json_extract(CASE WHEN typeof(o.payload_json)='text' AND json_valid(o.payload_json) THEN o.payload_json ELSE '{}' END,'$.attempt_id')
      AND t.current_assignment_id IS json_extract(CASE WHEN typeof(o.payload_json)='text' AND json_valid(o.payload_json) THEN o.payload_json ELSE '{}' END,'$.assignment_id')`,[task]);
}
