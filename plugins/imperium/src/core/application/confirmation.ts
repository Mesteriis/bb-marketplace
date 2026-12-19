// Подтверждение пользователю и агенту строится только из сохранённого `Result` (ADR-0006 §1): без чтения состояния и без
// собственных выводов. Ожидание внешнего подтверждения — `status.pending`, а не «выполнено».
import type { ErrorParams, Result } from "./result.ts";

export interface Confirmation {
  readonly i18n_key: string;
  readonly params: ErrorParams;
}

export function confirmation(result: Result): Confirmation {
  switch (result.status) {
    case "ok":
    case "accepted_pending": {
      const params: Record<string, string | number | null> = { event_id: result.event_id, entity_count: result.entity_refs.length };
      if (result.new_rev !== undefined) params.new_rev = result.new_rev;
      return { i18n_key: result.status === "ok" ? "status.ok" : "status.pending", params };
    }
    case "rejected":
    case "conflict":
      // Отказ без тела — повреждённая запись: успех не выдумываем, исход считаем неизвестным.
      return result.error === undefined
        ? { i18n_key: "status.outcome_unknown", params: {} }
        : { i18n_key: result.error.i18n_key, params: result.error.params };
    case "unknown":
      return { i18n_key: "status.outcome_unknown", params: {} };
  }
}
