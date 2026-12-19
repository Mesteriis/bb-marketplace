// Результат доменных операций и коды ошибок (C-DOM-1).
export type DomainErrorCode =
  | "transition_denied"
  | "invalid_state"
  | "dependency_cycle"
  | "self_acceptance_denied"
  | "task_has_owner"
  | "invalid_bbref"
  | "invalid_id"
  | "reassign_denied"
  | "block_reason_required"
  | "block_reason_forbidden"
  | "block_reason_mismatch";

export interface DomainError {
  readonly code: DomainErrorCode;
  /** Сообщение для пользователя, по-русски. */
  readonly message: string;
  /** Для `dependency_cycle`: путь цикла, например [A,B,C,A]. */
  readonly path?: readonly string[];
}

export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: DomainError };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (code: DomainErrorCode, message: string, path?: readonly string[]): Result<never> => ({
  ok: false,
  error: path ? { code, message, path } : { code, message },
});
