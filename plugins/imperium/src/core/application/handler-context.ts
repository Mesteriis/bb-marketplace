// Что получает обработчик (P3B-05d): замороженные копии конверта, субъекта и фактов. Событие, `command_log`, сверка ревизии и
// права идут по исходным объектам, которые обработчику недоступны.
import type { Tx } from "../storage/unit-of-work.ts";
import type { OperationContext } from "./registry.ts";

/** Замороженная глубокая копия значения команды — простого JSON. */
function frozenCopy<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return Object.freeze(value.map(frozenCopy)) as T;
  return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, held]) => [key, frozenCopy(held)]))) as T;
}

/** Исходный контекст команды, пока идёт её обработчик. Ключ — единица работы: производный контекст её не подменяет. */
const running = new WeakMap<Tx, OperationContext>();

/** Исходный контекст идущей в этой единице команды; вне обработчика — `undefined`. */
export const runningCommand = (tx: Tx): OperationContext | undefined => running.get(tx);

/** Вызывает обработчик на копиях; `actor` — тот же объект, что `envelope.actor`. */
export function runInContext<T>(source: OperationContext, handler: (ctx: OperationContext) => T): T {
  const envelope = frozenCopy(source.envelope);
  const facts = source.facts === undefined ? {} : { facts: frozenCopy(source.facts) };
  running.set(source.tx, source);
  try {
    return handler(Object.freeze({ ...source, envelope, actor: envelope.actor, ...facts }));
  } finally {
    running.delete(source.tx);
  }
}
