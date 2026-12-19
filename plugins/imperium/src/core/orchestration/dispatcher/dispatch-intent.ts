// `queued → dispatching` вместе с намерением запуска в одной единице работы (data-schema.md §0a.7 п.1, ADR-0003 §1 п.3–5, T047).
// Пока намерения нет, внешнего эффекта нет; поэтому попытка без намерения остаётся `queued` (переход `queued→unknown` запрещён).
import { transitionAttempt } from "../../domain/attempt-machine.ts";
import { enqueue, type EnqueueOutcome, type OutboxIntent } from "../../storage/outbox.ts";
import { InvalidArgument, type Tx } from "../../storage/unit-of-work.ts";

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
