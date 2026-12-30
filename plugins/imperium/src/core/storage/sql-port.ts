// Порт доступа к SQLite (C-STO-1, ADR-0002 §1). Ядро видит только этот интерфейс; единственная
// боевая реализация — адаптер над `bb.storage.database()`, тестовая — tests/support/sqlite-port.ts.
// Порт синхронный: better-sqlite3 хоста синхронен, и единица работы опирается на это.

export type SqlValue = string | number | null;
export type SqlParams = readonly SqlValue[];

export interface RunResult {
  /** Число изменённых строк: 0 у `UPDATE … WHERE rev=?` с устаревшей ревизией. */
  readonly changes: number;
  readonly lastInsertRowid: number;
}

export interface SqlReader {
  get<T = Record<string, SqlValue>>(sql: string, params?: SqlParams): T | undefined;
  all<T = Record<string, SqlValue>>(sql: string, params?: SqlParams): T[];
}

export interface SqlPort extends SqlReader {
  run(sql: string, params?: SqlParams): RunResult;
  /**
   * Выполняет `fn` в транзакции: исключение откатывает всё и пробрасывается дальше.
   * Вложенный вызов наследует режим внешней транзакции. Только true в аргументе
   * callback подтверждает BEGIN IMMEDIATE. Повышение режима через SAVEPOINT запрещено.
   */
  transaction<T>(fn: (immediate?: boolean) => T, options?: { immediate?: boolean }): T;
}

/** SAVEPOINT не может повысить режим внешнего BEGIN. */
export class ImmediateRequiredError extends Error {
  override readonly name = "ImmediateRequiredError";
}

/** Писатель не получен либо после ошибки устаревшего снимка подтверждён откат. */
export class StorageBusyError extends Error {
  override readonly name = "StorageBusyError";
}

/** Реализация порта обязана превращать нарушение ограничения SQLite (UNIQUE, CHECK, NOT NULL, триггер ABORT) в этот класс. */
export class SqlConstraintError extends Error {
  override readonly name = "SqlConstraintError";
  constructor(message: string) {
    super(message);
  }
}

/** Реализация порта обязана превращать попытку записи в режиме только чтения (`SQLITE_READONLY`) в этот класс. */
export class SqlReadOnlyError extends Error {
  override readonly name = "SqlReadOnlyError";
  constructor(message: string) {
    super(message);
  }
}

/**
 * Транзакция снята самим SQLite (`INSERT OR ROLLBACK`, `RAISE(ROLLBACK)`, `SQLITE_FULL`/`IOERR`/`BUSY`), а обработчик
 * перехватил ошибку и продолжил: любое обращение к порту внутри такой транзакции и её завершение отказывают этим классом.
 * Реализация порта обязана не допускать записи в режиме autocommit после снятия транзакции (C-STO-1 1.1).
 */
export class TxAbortedError extends Error {
  override readonly name = "TxAbortedError";
  readonly code = "transaction_aborted";
  constructor() {
    super("Транзакция снята базой данных: продолжать работу внутри неё нельзя, изменения не сохранены.");
  }
}

export type StorageErrorCode =
  | "conflict"
  | "transaction_aborted"
  | "safe_mode"
  | "constraint_violation"
  | "invalid_argument"
  | "migration_modified"
  | "migration_failed"
  | "migration_lock_violation";

export interface StorageError {
  readonly code: StorageErrorCode;
  /** Сообщение для пользователя, по-русски. */
  readonly message: string;
  /** Уточнение кода: причина безопасного режима, вид нарушения замка миграций. */
  readonly reason?: string;
}

export type StorageResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: StorageError };

export const storageOk = <T>(value: T): StorageResult<T> => ({ ok: true, value });
export const storageFail = (code: StorageErrorCode, message: string, reason?: string): StorageResult<never> => ({
  ok: false,
  error: reason === undefined ? { code, message } : { code, message, reason },
});
