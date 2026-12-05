import { experimental_PluginRpcCallError } from "@get-bb/plugin-sdk/app";

import { conversionCurrencyMessage } from "../../../core/registry/model.ts";

const messages = {
  session_ended: "Сеанс Ledger завершён.",
  forbidden: "Требуется действующий доступ к Ledger.",
  too_many_unlock_attempts: "Слишком много попыток входа в Ledger.",
  too_many_sessions: "Достигнут предел активных сеансов Ledger.",
  invalid: "Данные не прошли проверку.",
  conflict: "Данные Ledger изменились. Обновите их и повторите действие.",
  not_found: "Запрошенные данные Ledger не найдены.",
  transport_error: "Связь с Ledger недоступна.",
  invalid_response: "Ledger вернул некорректный ответ.",
  operation_failed: "Операция Ledger не выполнена.",
  outcome_unknown: "Связь с Ledger прервалась во время операции. Проверьте результат, прежде чем повторять.",
  reconnect_failed: "Ledger не отвечает. Повторите действие позже.",
} as const;

export class LedgerClientError extends Error {
  readonly code: keyof typeof messages;
  readonly retryAfterSeconds?: number;
  /**
   * The server's own refusal text for a conflict or a failed check. `message` stays generic because most screens cannot
   * tell a changed record from a refused rule; a screen that can tell them apart shows this instead. Not serialized.
   */
  readonly reason?: string;

  constructor(code: keyof typeof messages, retryAfterSeconds?: number, reason?: string) {
    super(messages[code]);
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    if (reason !== undefined) this.reason = reason;
  }

  toJSON() {
    return { code: this.code, message: this.message, retryAfterSeconds: this.retryAfterSeconds };
  }
}

export function rpcError(error: unknown): LedgerClientError {
  if (!(error instanceof experimental_PluginRpcCallError)) return new LedgerClientError("transport_error");
  if ((error.code === "invalid" || error.code === "conflict") && error.message === conversionCurrencyMessage) {
    const refusal = new LedgerClientError(error.code);
    refusal.message = conversionCurrencyMessage;
    return refusal;
  }
  switch (error.code) {
    case "conflict":
      return new LedgerClientError("conflict", undefined, error.message || undefined);
    case "forbidden":
    case "not_found":
    case "transport_error":
    case "invalid_response":
      return new LedgerClientError(error.code);
    case "invalid":
      return new LedgerClientError("invalid", undefined, error.message || undefined);
    case "invalid_input":
      return new LedgerClientError("invalid");
    default:
      return new LedgerClientError("operation_failed");
  }
}

export async function unlockError(response: Response): Promise<LedgerClientError> {
  if (response.status === 403 || response.status === 401) return new LedgerClientError("forbidden");
  if (response.status === 429) {
    const body: unknown = await response.json().catch(() => null);
    const code = body && typeof body === "object" && "error" in body ? body.error : undefined;
    if (code === "too_many_sessions") return new LedgerClientError(code);
    if (code === "too_many_unlock_attempts") {
      const header = response.headers.get("retry-after");
      const seconds = header && /^\d+$/.test(header) ? Number(header) : NaN;
      return new LedgerClientError(code, Number.isSafeInteger(seconds) ? seconds : undefined);
    }
  }
  return new LedgerClientError("operation_failed");
}
