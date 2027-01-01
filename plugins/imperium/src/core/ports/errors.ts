// AdapterError и результат вызова адаптера (C-PORTS-1 версия 1.0, ADR-0004 §2а.3).
import { z } from "zod";

/** Закрытый список кодов. Новый код — major C-PORTS-1. */
export const ADAPTER_ERROR_CODES = [
  "AdapterUnsupported",
  "AdapterTimeout",
  "AdapterRejected",
  "AdapterUnavailable",
  "AdapterUnknownOutcome",
] as const;

export type AdapterErrorCode = (typeof ADAPTER_ERROR_CODES)[number];

/** Машинная причина, закрытый список v1. Новое значение — minor C-PORTS-1 и строка ADR-0004 §2а.3. */
export const ADAPTER_ERROR_REASONS = [
  "invalid_request",
  "dispatch_hook_failed",
  "local_parent_only",
  "thread_not_found",
  // C-PORTS-1 1.2 (P3C-04b, ADR-0004 §2а.3, T182): отказы, которые адаптер формирует сам, без ответа хоста.
  "artifact_store_unavailable",
  "key_missing",
  "key_file_mode",
  // C-PORTS-1, P3C-02e: ответ SDK не того вида, сформирован адаптером без ответа хоста об ошибке (номер минорной версии — contracts.md).
  "invalid_response",
] as const;

export type AdapterErrorReason = (typeof ADAPTER_ERROR_REASONS)[number];

export const AdapterErrorSchema = z
  .object({
    code: z.enum(ADAPTER_ERROR_CODES),
    /** Нейтральное пояснение; русский текст для пользователя — слой i18n. */
    message: z.string(),
    /** Оригинал ответа хоста без изменений (R06-03). */
    originalDetail: z.string().optional(),
    /** `true`: хост отказал до создания объекта (например `502 dispatch_hook_failed` до треда). */
    beforeCreation: z.boolean().optional(),
    /** Отсутствует, если причина не опознана (тогда есть `originalDetail`). */
    reason: z.enum(ADAPTER_ERROR_REASONS).optional(),
  })
  .strict();

export type AdapterError = z.infer<typeof AdapterErrorSchema>;

export type AdapterResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: AdapterError };

export interface AdapterErrorExtras {
  readonly originalDetail?: string;
  readonly beforeCreation?: boolean;
  readonly reason?: AdapterErrorReason;
}

/** Чистый конструктор значения: без правил выбора кода (правило таймаута — в адаптере). */
export function adapterError(code: AdapterErrorCode, message: string, extras: AdapterErrorExtras = {}): AdapterError {
  const error: { code: AdapterErrorCode; message: string; originalDetail?: string; beforeCreation?: boolean; reason?: AdapterErrorReason } = {
    code,
    message,
  };
  if (extras.originalDetail !== undefined) error.originalDetail = extras.originalDetail;
  if (extras.beforeCreation !== undefined) error.beforeCreation = extras.beforeCreation;
  if (extras.reason !== undefined) error.reason = extras.reason;
  return error;
}

/**
 * Сигнал отмены — собственный минимальный структурный тип: ядро компилируется без DOM и типов node
 * (tsconfig.core.json), `AbortSignal` там недоступен. Настоящий `AbortSignal` ему удовлетворяет.
 */
export interface AbortSignalLike {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void, options?: { readonly once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

/** Параметры любого вызова порта: отмена и предел времени адаптера. */
export interface CallOptions {
  readonly signal?: AbortSignalLike;
  readonly timeoutMs?: number;
  /** Намерение, по которому идёт пуск: повтор того же намерения берёт ту же копию. */
  readonly intentId?: string;
  /** Подготовка набора делит срок между пусками одной выдачи. */
  readonly toolsetBudget?: () => number;
  readonly onToolsetPreparation?: (active: boolean) => void;
  readonly refuseBeforeStop?: () => boolean;
  readonly refuseAfterPreparation?: () => string | undefined;
}
