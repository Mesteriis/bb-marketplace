// Классы эффектов видов намерений и разбор исхода адаптера (ADR-0003 §2). Чистые функции, без вызовов портов.
import type { AdapterError } from "../../ports/index.ts";
import type { EffectClass } from "../../storage/outbox.ts";

/** Виды намерений, которые исполняет диспетчер, и класс эффекта каждого (ADR-0003 §2); строка с другим классом отвергается. */
export const INTENT_KINDS = {
  "thread.spawn": "mutating",
  "thread.send": "mutating",
  "node.send": "mutating",
  "thread.stop": "idempotent",
  "thread.archive": "idempotent",
  "thread.get": "read",
} as const satisfies Record<string, EffectClass>;

export type IntentKind = keyof typeof INTENT_KINDS;

const isKind = (kind: string): kind is IntentKind => Object.prototype.hasOwnProperty.call(INTENT_KINDS, kind);

export const expectedEffectClass = (kind: string): EffectClass | undefined => (isKind(kind) ? INTENT_KINDS[kind] : undefined);

/**
 * Определённый отказ (хост не выполнил действие): `AdapterRejected`, `AdapterUnsupported` и любой код с `beforeCreation=true`.
 * Всё остальное (таймаут, потеря ответа, недоступность) — неопределённый исход: хост мог выполнить действие.
 */
export function classifyAdapterError(error: AdapterError): "definite" | "indefinite" {
  if (error.code === "AdapterRejected" || error.code === "AdapterUnsupported") return "definite";
  return error.beforeCreation === true ? "definite" : "indefinite";
}
