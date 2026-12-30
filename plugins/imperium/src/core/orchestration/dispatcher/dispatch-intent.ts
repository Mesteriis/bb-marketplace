// `queued → dispatching` вместе с намерением запуска в одной единице работы (data-schema.md §0a.7 п.1, ADR-0003 §1 п.3–5, T047).
// Пока намерения нет, внешнего эффекта нет; поэтому попытка без намерения остаётся `queued` (переход `queued→unknown` запрещён).
import { transitionAttempt } from "../../domain/attempt-machine.ts";
import { enqueue, type EnqueueOutcome, type OutboxIntent, type OutboxRow } from "../../storage/outbox.ts";
import { cleanerOf, SENSITIVE_PAYLOAD } from "../../storage/sanitizer.ts";
import { isClosedStop } from "../../storage/stop-intent.ts";
import { isPausedManualReminder, isReminderKey } from "../../storage/reminders.ts";
import { InvalidArgument, type Tx, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { guardStop } from "../stop/issue.ts";
import { PARENT_UNREADABLE, type SpawnRequest, type SpawnThreadRequest } from "../../ports/threads.ts";

export interface BeginDispatchInput {
  readonly attemptId: string;
  /** Ревизия попытки, которую видел вызывающий. */
  readonly rev: number;
  readonly now: number;
  readonly intent: OutboxIntent;
}

/** Вызывать внутри `UnitOfWork.run`: откат единицы убирает и переход, и строку outbox. */
export function beginDispatch(tx: Tx, input: BeginDispatchInput): { readonly outboxId: EnqueueOutcome["id"] } {
  const row = tx.get<{ execution_state: string }>("SELECT execution_state FROM execution_attempt WHERE id = ?", [input.attemptId]);
  if (row === undefined) throw new InvalidArgument(`Попытка «${input.attemptId}» не найдена.`, "not_found");
  const step = transitionAttempt(row.execution_state as never, "dispatching");
  if (!step.ok || row.execution_state !== "queued") {
    throw new InvalidArgument(`Переход ${row.execution_state} → dispatching недопустим для попытки «${input.attemptId}».`, "illegal_transition");
  }
  tx.updateByRev({ table: "execution_attempt", key: { column: "id", value: input.attemptId }, rev: input.rev, set: { execution_state: "dispatching", updated_at: input.now } });
  return { outboxId: enqueue(tx, input.intent).id };
}

/**
 * Отказ до вызова порта: остановленное намерение либо значение, ставшее известным после постановки (P7-08b) — тогда
 * намерение к порту не уходит.
 */
export function refusalBeforeCall(uow: UnitOfWork, row: OutboxRow, clock: { now(): number }): string | undefined {
  const dedupeKey = "dedupeKey" in row ? row.dedupeKey ?? null : null;
  if (typeof dedupeKey === "string" && isReminderKey(dedupeKey) && row.kind === "thread.send" &&
      uow.read((reader) => isPausedManualReminder(reader, row.id))) return "reminder_paused";
  return guardStop(uow, row, clock, dedupeKey) ?? carriedValue(uow, row);
}

// Без очистителя строка не читается (эталон порядка обращений диспетчера).
function carriedValue(uow: UnitOfWork, row: OutboxRow): string | undefined {
  const clean = cleanerOf(uow);
  if (clean === undefined || isClosedStop(row.kind, row.payload)) return undefined;
  return clean.dirty(row.payload) ? SENSITIVE_PAYLOAD : undefined;
}

/** Удержание выдачи без списка известных значений: берутся только остановки из одних идентификаторов (D859). */
export function heldWithoutValues(held: ((row: OutboxRow) => boolean) | undefined): (row: OutboxRow) => boolean {
  return (row) => held?.(row) === true || !isClosedStop(row.kind, row.payload);
}

/** Учитываются два соседних отказа самого чтения BB, для той же карточки и того же главного. */
export function withParentFallback(uow: UnitOfWork, request: SpawnRequest): SpawnRequest {
  const card = request as SpawnThreadRequest;
  if (!card.parentOptional || card.parentThreadId === undefined) return request;
  const prior = uow.read((reader) => reader.all<{ attempt: number; issue: string | null; parent: string | null }>(
    `SELECT earlier.attempt_no AS attempt, d.last_error_code AS issue,
       json_extract(CASE WHEN json_valid(o.payload_json) THEN o.payload_json END, '$.parentThreadId') AS parent
     FROM execution_attempt current
     JOIN execution_attempt earlier ON earlier.task_id = current.task_id AND earlier.attempt_no BETWEEN current.attempt_no - 2 AND current.attempt_no - 1
     LEFT JOIN remote_dispatch d ON d.attempt_id = earlier.id AND d.side = 'executor' AND d.state = 'rejected'
     LEFT JOIN outbox o ON o.dedupe_key = 'dispatch:spawn:' || d.dispatch_id
     WHERE current.id = ? ORDER BY earlier.attempt_no DESC`,
    [card.metadata.attemptId],
  ));
  const refused = `AdapterUnavailable: ${PARENT_UNREADABLE}`;
  return prior.length === 2 && prior[0]!.attempt === prior[1]!.attempt + 1 &&
    prior.every(({ issue, parent }) => issue === refused && parent === card.parentThreadId)
    ? { ...card, allowUnreadParent: true }
    : request;
}
