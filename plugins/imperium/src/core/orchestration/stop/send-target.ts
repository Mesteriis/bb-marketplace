// P3D-05e (D881): сообщение в тред остановленной либо останавливаемой попытки оживило бы исполнителя после «Остановить».
// Одно правило для разбора перед выдачей и для сверки отправки; кто поставил намерение, значения не имеет.
import { cancelInTx, readQueue } from "../../storage/outbox.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";

export type SendRefusal = "attempt_stop_requested" | "attempt_closed";

export interface RefusedSend {
  readonly id: string;
  readonly reason: SendRefusal;
}

const ENDED: readonly string[] = ["stopped", "finished", "failed_agent", "failed_infra", "superseded"];
const CLOSED_PHASES: readonly string[] = ["accepted", "archived", "cancelled"];

const stopAsked = (reader: SqlReader, attemptId: string): boolean => reader.get(
  "SELECT 1 FROM event WHERE action='stop.requested' AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.attempt_id') END=?",
  [attemptId],
) !== undefined;

/** Почему попытке уже нельзя писать; `undefined` — можно либо такой попытки нет. */
function attemptRefusal(reader: SqlReader, attemptId: string): SendRefusal | undefined {
  const a = reader.get<{ state: string; phase: string; live: number }>(
    "SELECT a.execution_state AS state, t.phase, t.current_attempt_id IS a.id AS live FROM execution_attempt a JOIN task t ON t.id=a.task_id WHERE a.id=?",
    [attemptId],
  );
  if (a === undefined) return;
  if (!a.live || ENDED.includes(a.state) || CLOSED_PHASES.includes(a.phase)) return "attempt_closed";
  return a.state === "stop_requested" || stopAsked(reader, attemptId) ? "attempt_stop_requested" : undefined;
}

/** Попытки треда: нынешняя привязка, реестр и прежние избрания того же треда. */
function attemptsOf(reader: SqlReader, nodeId: string, threadId: string): string[] {
  return reader.all<{ id: string }>(`SELECT id FROM execution_attempt WHERE thread_node_id=? AND thread_id=?
    UNION SELECT attempt_id FROM remote_dispatch WHERE thread_node_id=? AND thread_id=?
    UNION SELECT d.attempt_id FROM event e JOIN json_each(e.entity_refs_json) t JOIN json_each(e.entity_refs_json) r
      JOIN remote_dispatch d ON d.dispatch_id=json_extract(r.value,'$.id') AND d.correlation_id=e.correlation_id
      WHERE e.action='dispatch.bound' AND json_extract(t.value,'$.type')='thread' AND json_extract(t.value,'$.id')=?
        AND json_extract(r.value,'$.type')='remote_dispatch'`,
    [nodeId, threadId, nodeId, threadId, `${nodeId}:${threadId}`]).map((row) => row.id);
}

/**
 * Отправка в тред. Приписанная сверкой принадлежит своей попытке (после смены треда тоже); иначе — всем попыткам треда: пока
 * хоть одна из них принимает сообщения, отправка уходит. Тред без попыток (чужой) не трогается.
 */
export function threadRefusal(reader: SqlReader, nodeId: string, outboxId: string, threadId: string): SendRefusal | undefined {
  const marked = reader.get<{ id: string | null }>("SELECT json_extract(value,'$.attemptId') AS id FROM meta WHERE key=?", [`send_block:${outboxId}`])?.id;
  const reasons = (marked ? [marked] : attemptsOf(reader, nodeId, threadId)).map((id) => attemptRefusal(reader, id));
  if (reasons.length === 0 || reasons.includes(undefined)) return;
  return reasons.includes("attempt_stop_requested") ? "attempt_stop_requested" : "attempt_closed";
}

/** Сообщение узлу (`attempt.message`) называет попытку в теле конверта, как `attempt.stop`. */
function envelopeRefusal(reader: SqlReader, envelope: { kind?: unknown; payload?: unknown } | undefined): SendRefusal | undefined {
  if (envelope?.kind !== "attempt.message" || typeof envelope.payload !== "string") return;
  let body: { attempt_id?: unknown } | null;
  try { body = JSON.parse(envelope.payload); } catch { return; }
  return typeof body?.attempt_id === "string" ? attemptRefusal(reader, body.attempt_id) : undefined;
}

function sendRefusal(reader: SqlReader, nodeId: string, row: { id: string; kind: string; payload: unknown }): SendRefusal | undefined {
  const payload = row.payload as { threadId?: unknown; envelope?: { kind?: unknown; payload?: unknown } } | null;
  if (row.kind === "node.send") return envelopeRefusal(reader, payload?.envelope);
  return row.kind === "thread.send" && typeof payload?.threadId === "string" ? threadRefusal(reader, nodeId, row.id, payload.threadId) : undefined;
}

/** Перед выдачей: ждущие сообщения остановленным и останавливаемым попыткам снимаются с причиной. */
export function refuseStaleSends(tx: Tx, deps: { readonly nodeId: string; readonly clock: { now(): number } }): void {
  for (const row of readQueue(tx).pending) {
    const reason = sendRefusal(tx, deps.nodeId, row);
    if (reason !== undefined) cancelInTx(tx, row.id, { now: deps.clock.now(), error: reason });
  }
}

/** Снятые этим правилом отправки — для состояния. Причина стоит в начале `last_error` строки. */
export const refusedSends = (reader: SqlReader): readonly RefusedSend[] => reader.all<RefusedSend>(
  `SELECT id, CASE WHEN instr(last_error,'attempt_closed')=1 THEN 'attempt_closed' ELSE 'attempt_stop_requested' END AS reason
   FROM outbox WHERE state='cancelled' AND kind IN ('thread.send','node.send') AND typeof(id)='text'
     AND (instr(last_error,'attempt_stop_requested')=1 OR instr(last_error,'attempt_closed')=1) ORDER BY id`,
);
