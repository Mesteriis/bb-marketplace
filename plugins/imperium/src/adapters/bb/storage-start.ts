// Запуск хранилища (P3C-04, R-06(б)): «результат раннера → безопасный режим → единица работы».
// Ветвление живёт здесь, а не в `src/composition/storage.ts`: слой композиции — только регистрации, без операторов управления
// (tests/architecture.test.ts). Принимает готовые порты (`SqlPort`, `MigrationHost`), хэндла БД и `bb` не видит.
// Порядок запуска (ADR-0003 §3 п.1–5): миграции → состояние безопасного режима → единица работы → регистрация обработчиков.
// Если миграции не прошли (`migration_failed`, `migration_modified`, исключение раннера), хранилище не открывается: `UnitOfWork`
// не создаётся, обработчики не регистрируются, плагин не ready (ADR-0003 §3 п.1). Безопасный режим — только `schema_too_new`,
// `backup_required` и причины карантина.
// `createSafeModeState` здесь создаётся от исхода раннера; карантинные причины старта (откат базы, ключ) добавляет P3D-01
// через тот же `safeMode.enter`.
import { runMigrations, type MigrationDef, type MigrationHost, type MigrationOutcome } from "../../core/storage/migrate.ts";
import { createSafeModeState, type SafeModeReason, type SafeModeState } from "../../core/storage/safe-mode.ts";
import { storageFail, storageOk, type SqlPort, type StorageError } from "../../core/storage/sql-port.ts";
import { createUnitOfWork, type UnitOfWork } from "../../core/storage/unit-of-work.ts";

export interface StartedStorage {
  /** Все записи идут только через неё; в безопасном режиме запись отказывает, чтение работает. */
  readonly uow: UnitOfWork;
  /** Единственный источник истины о запрете записи; `enter` — для причин карантина (P3D-01). */
  readonly safeMode: SafeModeState;
  readonly outcome: MigrationOutcome;
}

export interface StorageStartDeps {
  readonly port: SqlPort;
  readonly host: MigrationHost;
  readonly defs: readonly MigrationDef[];
  /** Источник времени (мс эпохи) для срока разрешения `breaking` по копии (ADR-0002 §3); часы подставляет композиция. */
  readonly now: () => number;
  /** Регистрация обработчиков и сигнал готовности: вызывается только после миграций и только при их успехе. */
  readonly register: (started: StartedStorage) => void;
}

/** Причина запрета записи по исходу раннера. Безопасный режим без причины — fail-closed: запись не открывается (M-02). */
export function safeModeReasonOf(outcome: MigrationOutcome): SafeModeReason | null {
  if (outcome.status !== "safe_mode") return null;
  return outcome.reason ?? "schema_unreadable";
}

/** Безопасная для журнала часть исключения: только имя и код в строгом формате, текст сообщения не берётся (R2-S1). */
export interface FailureCause {
  readonly name: string;
  readonly code?: string;
}

/** Отказ запуска: `StorageError` плюс `cause` для исключения раннера. Совместим с `StorageResult` (поле добавочное). */
export interface StartError extends StorageError {
  readonly cause?: FailureCause;
}

export type StartResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: StartError };

const FAILED_MESSAGE = "Миграции базы данных не выполнены: хранилище не открыто, плагин не готов.";
const NAME_FORMAT = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const CODE_FORMAT = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * `name` и `code` исключения проходят только в виде идентификатора; остальное (в том числе `message`) отбрасывается.
 * Каждое свойство читается один раз: геттер или `Proxy` исключения не должны ни бросить наружу, ни отдать разное значение
 * при проверке и при использовании (D-03). Если чтение бросает, причины нет (`undefined`), текст чужого исключения не берётся.
 */
export function causeOf(error: unknown): FailureCause | undefined {
  try {
    const record = typeof error === "object" && error !== null ? (error as { name?: unknown; code?: unknown }) : {};
    const rawName = record.name;
    const rawCode = record.code;
    const name = typeof rawName === "string" && NAME_FORMAT.test(rawName) ? rawName : "Error";
    return typeof rawCode === "string" && CODE_FORMAT.test(rawCode) ? { name, code: rawCode } : { name };
  } catch {
    return undefined;
  }
}

/**
 * Раннер ядра. `migration_failed` и `migration_modified` (ADR-0003 §3 п.1, T182 вариант (а)) и любое исключение раннера —
 * отказ `migration_failed` (причина в `reason`): версия схемы неопределённа, читать такую базу через `UnitOfWork` небезопасно.
 * Текст хоста наружу не идёт ни из исключения, ни из упавшего оператора (N-1): он может содержать данные базы.
 * Журнала хоста здесь нет (логгер подключает P3D-01), поэтому сообщение его не обещает; имя и код исключения несёт `cause`.
 */
function migrate(deps: StorageStartDeps): StartResult<MigrationOutcome> {
  try {
    const result = runMigrations({ port: deps.port, host: deps.host, defs: deps.defs, now: deps.now });
    if (result.ok || (result.error.code !== "migration_failed" && result.error.code !== "migration_modified")) return result;
    return storageFail("migration_failed", FAILED_MESSAGE, result.error.code);
  } catch (error) {
    const cause = causeOf(error);
    const base: StartError = { code: "migration_failed", message: FAILED_MESSAGE, reason: "runner_exception" };
    return { ok: false, error: cause === undefined ? base : { ...base, cause } };
  }
}

/**
 * Миграции → безопасный режим → единица работы → регистрация обработчиков (ADR-0003 §3 п.1–5).
 * Отказ миграции (`migration_failed`, `migration_modified`, исключение раннера) возвращается как `migration_failed`:
 * обработчики не регистрируются, плагин не становится ready. Нарушение замка миграций возвращается как есть.
 */
export function startStorage(deps: StorageStartDeps): StartResult<StartedStorage> {
  const migrated = migrate(deps);
  if (!migrated.ok) return migrated;
  const safeMode = createSafeModeState(safeModeReasonOf(migrated.value));
  const started: StartedStorage = { uow: createUnitOfWork(deps.port, safeMode.current), safeMode, outcome: migrated.value };
  deps.register(started);
  return storageOk(started);
}
