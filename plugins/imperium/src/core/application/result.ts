// Результат команды (C-CMD-1 версия 1, ADR-0006 §1). Сохраняется в `command_log.outcome_json` и возвращается при повторе.
export const RESULT_STATUSES = ["ok", "accepted_pending", "rejected", "conflict", "unknown"] as const;
export type ResultStatus = (typeof RESULT_STATUSES)[number];

export type ErrorParams = Readonly<Record<string, string | number | boolean | null>>;

export interface ResultError {
  readonly code: string;
  /** Ключ каталога строк: ядро возвращает ключ и параметры, не готовый текст (ADR-0006 §7). */
  readonly i18n_key: string;
  readonly params: ErrorParams;
  readonly retryable: boolean;
  /** Текст ошибки внешней системы как есть: не переводится и не меняется. */
  readonly original_detail?: string;
}

export interface EntityRef {
  readonly type: string;
  readonly id: string;
  readonly rev: number;
}

export interface Result {
  readonly status: ResultStatus;
  readonly entity_refs: readonly EntityRef[];
  readonly new_rev?: number;
  /** Событие журнала, записанное этой командой; у неисполненной (rejected, conflict, unknown) его нет. */
  readonly event_id: string | null;
  readonly error?: ResultError;
}

export const failed = (status: "rejected" | "conflict" | "unknown", error: ResultError): Result => ({
  status, entity_refs: [], event_id: null, error,
});

const isRef = (r: unknown): boolean => {
  const x = r as Record<string, unknown> | null;
  return typeof x === "object" && x !== null && typeof x.type === "string" && typeof x.id === "string" && Number.isInteger(x.rev);
};

const isError = (e: unknown): boolean => {
  const x = e as Record<string, unknown> | null;
  return (
    typeof x === "object" && x !== null && typeof x.code === "string" && typeof x.i18n_key === "string" &&
    typeof x.params === "object" && x.params !== null && typeof x.retryable === "boolean" &&
    (x.original_detail === undefined || typeof x.original_detail === "string")
  );
};

function validOutcome(v: Record<string, unknown>): boolean {
  if (v.new_rev !== undefined && !Number.isInteger(v.new_rev)) return false;
  if (v.error !== undefined && !isError(v.error)) return false;
  // Исполненная команда несёт событие, неисполненная — тело ошибки.
  const executed = v.status === "ok" || v.status === "accepted_pending";
  return executed ? typeof v.event_id === "string" : v.error !== undefined && v.event_id === null;
}

/** Проверка формы сохранённого исхода: чужая или повреждённая запись не выдаётся за Result. */
export function isStoredResult(value: unknown): value is Result {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (!(RESULT_STATUSES as readonly unknown[]).includes(v.status)) return false;
  if (!Array.isArray(v.entity_refs) || !v.entity_refs.every(isRef)) return false;
  if (v.event_id !== null && typeof v.event_id !== "string") return false;
  return validOutcome(v);
}
