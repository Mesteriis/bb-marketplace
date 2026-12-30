// P7-08b (D859, D873): намерения остановки, тело которых код собирает только из идентификаторов и чисел, — остановка треда,
// отмена задачи и архив лишнего треда. Они ставятся и выдаются без списка известных значений: остановка не зависит от чтения
// настроек. Схема закрытая: лишнее поле либо свободный текст — обычное намерение со сторожем.
import { z } from "zod";

const id = z.string().regex(/^[A-Za-z0-9._:-]{1,200}$/);
const count = z.number().int().nonnegative();
const thread = z.strictObject({ threadId: id });
/** Привязка остановки (`orchestration/stop/address.ts`). */
const binding = z.strictObject({
  attempt_id: id, assignment_id: id, task_id: id, epoch: count, fence_epoch: count, fence_attempt: count, node_id: id, thread_id: id,
});
/** Тело конверта `attempt.stop` (`orchestration/stop/delivery.ts`). */
const remote = binding.extend({ correlation_id: id, fence: z.strictObject({ epoch: count, attempt: count }), reason: z.literal("request_stop") });

/** Разобранное тело; строка не в каноническом виде (повтор ключа, лишние пробелы) — `undefined`: хранится она целиком. */
const parsed = (text: string): unknown => {
  try {
    const value = JSON.parse(text) as unknown;
    return JSON.stringify(value) === text ? value : undefined;
  } catch {
    return undefined;
  }
};

const SHAPES: ReadonlyMap<string, z.ZodType> = new Map<string, z.ZodType>([
  ["thread.stop", thread.extend({ ref: binding.optional(), firstTurnOnly: z.literal(true).optional() })],
  ["thread.archive", thread.extend({ campaignId: id.optional() })],
  // Родитель отмены задачи (`application/ops/task.ts`).
  ["request_stop", z.strictObject({ task_id: id, attempt_id: id.nullable(), assignment_id: id.nullable() })],
  ["node.send", z.strictObject({
    envelope: z.strictObject({ kind: z.literal("attempt.stop"), payload: z.string().refine((text) => remote.safeParse(parsed(text)).success) }),
  })],
]);

export const isClosedStop = (kind: string, payload: unknown): boolean => SHAPES.get(kind)?.safeParse(payload).success === true;

/** Тело событий остановки (`orchestration/stop`): привязка, номер вызова либо статус; у присоединения — идентификатор выдачи. */
const stopFact = z.union([
  binding.extend({ thread_id: id.nullable(), attempts: count.optional(), status: id.optional() }),
  z.strictObject({ delivery: id }),
  // Определённый отказ хоста (`stop.refused`): код из закрытого перечня адаптера.
  z.strictObject({ attempt_id: id, outbox_id: id, code: id }),
]);

/**
 * Событие, собранное кодом остановки: тело по закрытой схеме, корреляция — идентификатор либо ключ требования из того же тела.
 * Оно пишется дословно: по нему остановка сверяется перед выдачей, и значение настройки, совпавшее с идентификатором, не
 * должно ни переписывать его, ни отклонять (D941).
 */
export const isClosedStopEvent = (correlationId: string, payload: unknown): boolean =>
  stopFact.safeParse(payload).success &&
  (id.safeParse(correlationId).success || correlationId === `attempt.stop:${JSON.stringify(payload).slice(0, -"null}".length)}`);
