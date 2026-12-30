// Запуск хранилища (P3C-04, R-06(б)): «результат раннера → безопасный режим → единица работы».
// Ветвление живёт здесь, а не в `src/composition/storage.ts`: слой композиции — только регистрации, без операторов управления
// (tests/architecture.test.ts). Принимает готовые порты (`SqlPort`, `MigrationHost`), хэндла БД и `bb` не видит.
// Порядок запуска: открытие базы → проверенная копия перед обновлением схемы → миграции → безопасный режим →
// единица работы → регистрация обработчиков.
// Если миграции не прошли (`migration_failed`, `migration_modified`, исключение раннера), хранилище не открывается: `UnitOfWork`
// не создаётся, обработчики не регистрируются, плагин не ready (ADR-0003 §3 п.1). Безопасный режим — только `schema_too_new`,
// `backup_required` и причины карантина.
// `createSafeModeState` здесь создаётся от исхода раннера; карантинные причины старта (откат базы, ключ) добавляет P3D-01
// через тот же `safeMode.enter`.
import type { createBackupArchive } from "./backup-archive.ts";
import { createBackupSql } from "./backup.ts";
import { pipelineSignal, type Publish } from "./pipeline-signal.ts";
import { runBackup } from "../../core/storage/backup/run.ts";
import type { BackupErrorCode, BackupFilesPort, BackupRecord } from "../../core/storage/backup/types.ts";
import { checkStartupIdentity } from "../../core/storage/instance-identity.ts";
import type { KvPort } from "../../core/storage/kv-port.ts";
import { readMeta } from "../../core/storage/meta.ts";
import { blockedBreakingGroup, migrationNeedsBackup, runMigrations, type MigrationDef, type MigrationHost, type MigrationOutcome } from "../../core/storage/migrate.ts";
import { createSafeModeState, type QuarantineReason, type SafeModeReason, type SafeModeState } from "../../core/storage/safe-mode.ts";
import { storageFail, storageOk, type SqlPort, type StorageError } from "../../core/storage/sql-port.ts";
import type { Sanitizer } from "../../core/storage/sanitizer.ts";
import { installPipelineMarks } from "../../core/storage/pipeline-marks.ts";
import { createUnitOfWork, type UnitOfWork } from "../../core/storage/unit-of-work.ts";

/** Копия при запуске (P3C-04e): исход для интерфейса. `no_path` и `failed` дают `backup_required` (баннер), коды без текста хоста. */
export type StartBackupInfo =
  | { readonly status: "not_needed" | "done" | "no_path" | "not_configured" | "quarantined" }
  | { readonly status: "failed"; readonly code: BackupErrorCode | "state_unreadable" };

/** Настройки копии: `path` — `backup.path` владельца (абсолютный, вне каталога плагина); не задан — копии нет. */
export interface StartBackupConfig {
  readonly path: string | undefined;
  readonly files: BackupFilesPort;
  readonly pluginDirs: readonly string[];
  readonly beforeEveryMigration?: boolean;
  readonly record?: (copy: BackupRecord) => void;
  readonly forbiddenLiterals?: () => readonly string[];
}

export interface StartedStorage {
  /** Все записи идут только через неё; в безопасном режиме запись отказывает, чтение работает. */
  readonly uow: UnitOfWork;
  /** Единственный источник истины о запрете записи; `enter` — для причин карантина (P3D-01). */
  readonly safeMode: SafeModeState;
  readonly outcome: MigrationOutcome;
  /** Что сделано с копией до миграций; `not_configured` — композиция не передала блок `backup`; `no_path` — владелец не задал путь. */
  readonly backup: StartBackupInfo;
  readonly archive?: () => ReturnType<typeof createBackupArchive>;
  readonly daily?: () => boolean;
}

export interface StorageStartDeps {
  readonly port: SqlPort;
  readonly host: MigrationHost;
  readonly defs: readonly MigrationDef[];
  /** Источник времени (мс эпохи) для срока разрешения `breaking` по копии (ADR-0002 §3); часы подставляет композиция. */
  readonly now: () => number;
  /** Копия перед изменением существующей схемы. */
  readonly backup: StartBackupConfig | null;
  readonly archive?: (safeMode: SafeModeState["current"]) => ReturnType<typeof createBackupArchive>;
  readonly daily?: () => boolean;
  /** Итог предварительных карантинных проверок (`preStartQuarantine`, ADR-0002 §3, T346 R-03); `null` — карантина нет. */
  readonly quarantine: QuarantineReason | null;
  /** Регистрация обработчиков и сигнал готовности: вызывается только после миграций и только при их успехе. */
  readonly register: (started: StartedStorage) => void;
  /** Очистка записываемого (P7-08b); без неё — только изолированные тесты. */
  readonly sanitizer?: Sanitizer;
  /** Толчок окну после записи, менявшей заявку или конвейер (T1575); без него — только изолированные тесты. */
  readonly publish?: Publish;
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
 * Предварительные карантинные проверки до копии и миграций (ADR-0002 §3, ADR-0003 §3 п.1б): мета повреждена, зеркало `kv`
 * нечитаемо, чужой экземпляр, откат базы. `key_missing` остаётся после миграций. Пустая база и база без идентичности — не
 * карантин здесь: идентичность создаёт запуск узла до копии, а без неё копия даёт `source_unreadable` → `backup_required`.
 */
export async function preStartQuarantine(port: SqlPort, kv: KvPort): Promise<QuarantineReason | null> {
  if (port.get("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='meta'") === undefined) return null;
  let meta;
  try {
    meta = readMeta(port);
  } catch {
    return "meta_unreadable";
  }
  if (!meta.ok) return "meta_unreadable";
  if (meta.value === null) return null;
  const verdict = await checkStartupIdentity(kv, meta.value);
  return verdict.status === "quarantined" && verdict.reason !== "key_missing" ? verdict.reason : null;
}

/**
 * Раннер ядра. `migration_failed` и `migration_modified` (ADR-0003 §3 п.1, T182 вариант (а)) и любое исключение раннера —
 * отказ `migration_failed` (причина в `reason`): версия схемы неопределённа, читать такую базу через `UnitOfWork` небезопасно.
 * Текст хоста наружу не идёт ни из исключения, ни из упавшего оператора (N-1): он может содержать данные базы.
 * Журнала хоста здесь нет (логгер подключает P3D-01), поэтому сообщение его не обещает; имя и код исключения несёт `cause`.
 */
function migrate(deps: StorageStartDeps, holdWrites?: SafeModeReason): StartResult<MigrationOutcome> {
  try {
    const result = runMigrations({ port: deps.port, host: deps.host, defs: deps.defs, now: deps.now, holdBreaking: holdWrites !== undefined, holdWrites });
    if (result.ok || (result.error.code !== "migration_failed" && result.error.code !== "migration_modified")) return result;
    return storageFail("migration_failed", FAILED_MESSAGE, result.error.reason ?? result.error.code);
  } catch (error) {
    const cause = causeOf(error);
    const base: StartError = { code: "migration_failed", message: FAILED_MESSAGE, reason: "runner_exception" };
    return { ok: false, error: cause === undefined ? base : { ...base, cause } };
  }
}

/**
 * Нужна ли копия — решает ядро (`blockedBreakingGroup`, ADR-0002 §3), а не адаптер: те же `defs`, что получает `runMigrations`,
 * состояние схемы адаптер не строит. `null` — копия не нужна (нет заблокированной группы, пустая база, безопасный режим,
 * список, который раннер отвергнет до хоста). Правила свежести и полноты разрешения здесь нет.
 */
const breakingBlocked = (deps: StorageStartDeps): boolean | "migration_journal_gap" => {
  const group = blockedBreakingGroup(deps.defs, deps.host, { reader: deps.port, now: deps.now, holdBreaking: deps.quarantine !== null });
  return group === "migration_journal_gap" ? group : group !== null;
};

/**
 * Разрыв журнала прерывает запуск. При отказе копии вся прежняя схема остаётся доступной для чтения.
 */
function backupBeforeMigration(deps: StorageStartDeps): StartBackupInfo | "migration_journal_gap" {
  if (deps.quarantine !== null) return { status: "quarantined" };
  try {
    const needed = breakingBlocked(deps);
    if (needed === "migration_journal_gap") return needed;
    if (!needed && !protectEveryMigration(deps)) return { status: "not_needed" };
  } catch {
    return { status: "failed", code: "state_unreadable" };
  }
  return createStartupBackup(deps);
}

function protectEveryMigration(deps: StorageStartDeps): boolean {
  return deps.backup?.beforeEveryMigration === true && migrationNeedsBackup(deps.defs, deps.host, {
    reader: deps.port, now: deps.now, holdBreaking: false,
  });
}

function createStartupBackup(deps: StorageStartDeps): StartBackupInfo {
  const cfg = deps.backup;
  if (cfg === null) return { status: "not_configured" };
  if (cfg.path === undefined || cfg.path.trim() === "") return { status: "no_path" };
  try {
    const result = runBackup(
      { port: deps.port, backup: createBackupSql(deps.port), files: cfg.files, now: deps.now, backupPath: cfg.path, pluginDirs: cfg.pluginDirs, safeMode: () => null, forbiddenLiterals: cfg.forbiddenLiterals },
      { defs: deps.defs, distinct: cfg.record !== undefined },
    );
    if (!result.ok) return { status: "failed", code: result.error.code };
    cfg.record?.(result.value);
    return result.value.recorded ? { status: "done" } : { status: "failed", code: "not_recorded" };
  } catch {
    return { status: "failed", code: "copy_failed" };
  }
}

function migrationAfterBackup(deps: StorageStartDeps, backup: StartBackupInfo): StartResult<MigrationOutcome> {
  const accepted = backup.status === "done" || backup.status === "not_needed";
  return migrate(deps, deps.quarantine ?? (accepted ? undefined : "backup_required"));
}

/**
 * Миграции → безопасный режим → единица работы → регистрация обработчиков (ADR-0003 §3 п.1–5).
 * Отказ миграции (`migration_failed`, `migration_modified`, исключение раннера) возвращается как `migration_failed`:
 * обработчики не регистрируются, плагин не становится ready. Нарушение замка миграций возвращается как есть.
 */
export function startStorage(deps: StorageStartDeps): StartResult<StartedStorage> {
  const backup = backupBeforeMigration(deps);
  if (backup === "migration_journal_gap") return storageFail("migration_failed", FAILED_MESSAGE, backup);
  const migrated = migrationAfterBackup(deps, backup);
  if (!migrated.ok) return migrated;
  const runnerReason = safeModeReasonOf(migrated.value);
  const quarantined = deps.quarantine;
  // Причина схемы (`schema_too_new`, `schema_unreadable`) сильнее карантина (ADR-0002 §5); карантин сильнее `backup_required`.
  const schemaReason = runnerReason === "schema_too_new" || runnerReason === "schema_unreadable";
  const reason = schemaReason || quarantined === null ? runnerReason : quarantined;
  const outcome: MigrationOutcome =
    reason === null || reason === runnerReason ? migrated.value : { status: "safe_mode", schemaVersion: migrated.value.schemaVersion, reason };
  const safeMode = createSafeModeState(reason);
  const signal = deps.publish === undefined ? undefined : pipelineSignal(deps.port, deps.publish);
  const started: StartedStorage = { uow: createUnitOfWork(deps.port, safeMode.current, deps.sanitizer, signal), safeMode, outcome, backup,
    archive: deps.archive && (() => deps.archive!(safeMode.current)), daily: deps.daily,
  };
  // После очистителя: до него в базу пишут только миграции (P7-08b, D873).
  installPipelineMarks(deps.port);
  deps.register(started);
  return storageOk(started);
}
