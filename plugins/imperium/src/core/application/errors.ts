// Ошибки команды (C-CMD-1): код, ключ строки, параметры, признак повтора, оригинальный текст внешней системы.
import type { ErrorParams, ResultError } from "./result.ts";

const CODE = /^[a-z][a-z0-9_]*$/;

export interface OperationErrorOptions {
  readonly retryable?: boolean;
  readonly originalDetail?: string;
}

/** Тело ошибки; ключ строки — `error.<код>`. Код — машинный идентификатор, не локализуется. */
export function operationError(code: string, params: ErrorParams = {}, options: OperationErrorOptions = {}): ResultError {
  if (!CODE.test(code)) throw new Error(`Недопустимый код ошибки «${code}»: латиница в нижнем регистре, цифры и «_».`);
  return {
    code,
    i18n_key: `error.${code}`,
    params,
    retryable: options.retryable ?? false,
    ...(options.originalDetail === undefined ? {} : { original_detail: options.originalDetail }),
  };
}

/** Брошенный обработчиком отказ: единица работы откатывается, команда получает `rejected` с этим телом. */
export class OperationError extends Error {
  readonly body: ResultError;
  constructor(body: ResultError) {
    super(`${body.code}`);
    this.name = "OperationError";
    this.body = body;
  }
}

/** Отказ ревизии: `expected_rev` команды не совпал с фактической. */
export class RevConflictError extends Error {
  /** Параметры отказа. `entity` называет, чья ревизия разошлась, у операции с несколькими сущностями (P3B-09, D753). */
  readonly params: ErrorParams;
  constructor(expected: number, actual: number, entity?: string) {
    super(`rev_conflict: ожидалась ревизия ${expected}, фактическая ${actual}`);
    this.name = "RevConflictError";
    this.params = { expected, actual, ...(entity === undefined ? {} : { entity }) };
  }
}

export interface AdapterFailure {
  readonly code?: string;
  readonly message?: string;
}

/** Ошибка адаптера: оригинал (`code`, иначе `message`) уходит в `original_detail` без изменений. */
export function adapterRejected(failure: AdapterFailure): ResultError {
  const original = failure.code ?? failure.message;
  return operationError("adapter_rejected", {}, original === undefined ? {} : { originalDetail: original });
}
