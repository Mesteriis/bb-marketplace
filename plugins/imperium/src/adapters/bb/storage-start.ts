// Запуск хранилища (P3C-04, R-06(б)): «результат раннера → безопасный режим → единица работы».
// Ветвление живёт здесь, а не в `src/composition/storage.ts`: слой композиции — только регистрации, без операторов управления
// (tests/architecture.test.ts). Принимает готовые порты (`SqlPort`, `MigrationHost`), хэндла БД и `bb` не видит.
// Порядок запуска (ADR-0003 §3 п.1–5; P3C-04e): открытие базы → копия (если впереди `breaking`-группа без действующего
// разрешения) → миграции → состояние безопасного режима → единица работы → регистрация обработчиков.
// Если миграции не прошли (`migration_failed`, `migration_modified`, исключение раннера), хранилище не открывается: `UnitOfWork`
// не создаётся, обработчики не регистрируются, плагин не ready (ADR-0003 §3 п.1). Безопасный режим — только `schema_too_new`,
// `backup_required` и причины карантина.
// `createSafeModeState` здесь создаётся от исхода раннера; карантинные причины старта (откат базы, ключ) добавляет P3D-01
// через тот же `safeMode.enter`.
import { runBackup } from "../../core/storage/backup/run.ts";
import type { BackupErrorCode, BackupFilesPort } from "../../core/storage/backup/types.ts";
import { checkStartupIdentity } from "../../core/storage/instance-identity.ts";
import type { KvPort } from "../../core/storage/kv-port.ts";
import { readMeta } from "../../core/storage/meta.ts";
import { runMigrations, type MigrationDef, type MigrationHost, type MigrationOutcome } from "../../core/storage/migrate.ts";
import { createSafeModeState, evaluateSchemaState, type QuarantineReason, type SafeModeReason, type SafeModeState } from "../../core/storage/safe-mode.ts";
import { storageFail, storageOk, type SqlPort, type StorageError } from "../../core/storage/sql-port.ts";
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
}

export interface StorageStartDeps {
  readonly port: SqlPort;
  readonly host: MigrationHost;
  readonly defs: readonly MigrationDef[];
  /** Источник времени (мс эпохи) для срока разрешения `breaking` по копии (ADR-0002 §3); часы подставляет композиция. */
  readonly now: () => number;
  /** Копия перед `breaking`-группой (ADR-0002 §3–§4). Без блока копия невозможна, а группа без действующего разрешения не применяется. */
  readonly backup: StartBackupConfig | null;
  /** Итог предварительных карантинных проверок (`preStartQuarantine`, ADR-0002 §3, T346 R-03); `null`/не задан — карантина нет. */
  readonly quarantine?: QuarantineReason | null;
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
 * При карантине `breaking`-группа не применяется, даже если действующее разрешение есть (ручная копия): раннеру отдаётся только
 * префикс списка до первой `breaking`-группы новее базы (ADR-0002 §3, T346 R-03). Additive-миграции идут как раньше.
 */
function migratableDefs(deps: StorageStartDeps): readonly MigrationDef[] {
  if (deps.quarantine == null) return deps.defs;
  const state = evaluateSchemaState(deps.port, deps.defs.reduce((max, d) => Math.max(max, d.version), 0));
  if (state.safeMode || state.version === 0) return deps.defs;
  const cut = deps.defs.findIndex((d) => d.group === "breaking" && d.version > state.version);
  return cut === -1 ? deps.defs : deps.defs.slice(0, cut);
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
function migrate(deps: StorageStartDeps): StartResult<MigrationOutcome> {
  try {
    const result = runMigrations({ port: deps.port, host: deps.host, defs: migratableDefs(deps), now: deps.now });
    if (result.ok || (result.error.code !== "migration_failed" && result.error.code !== "migration_modified")) return result;
    return storageFail("migration_failed", FAILED_MESSAGE, result.error.code);
  } catch (error) {
    const cause = causeOf(error);
    const base: StartError = { code: "migration_failed", message: FAILED_MESSAGE, reason: "runner_exception" };
    return { ok: false, error: cause === undefined ? base : { ...base, cause } };
  }
}

/** Порт для пробы раннера: чтение — настоящее, запись — пустая (проба не пишет в базу, в том числе не снимает ключи разрешения). */
const readOnlyProbe = (port: SqlPort): SqlPort => ({ ...port, run: () => ({ changes: 0, lastInsertRowid: 0 }) });

/**
 * Нужна ли копия — решает раннер, а не адаптер (R-02): проба — тот же `runMigrations` с хостом, который ничего не применяет
 * и запоминает, какой префикс списка пустил бы раннер. Копия нужна, только если раннер остановился на `backup_required`
 * и первая `breaking`-группа новее базы в этот префикс не вошла (разрешения на неё нет, нет полного, нет свежего).
 * Безопасные режимы (`schema_too_new`, `schema_unreadable`), пустая база, готовность — копия не нужна.
 * Правило свежести и полноты разрешения живёт только в `migrate.ts`.
 */
function copyNeeded(deps: StorageStartDeps): boolean {
  const state = evaluateSchemaState(deps.port, deps.defs.reduce((max, d) => Math.max(max, d.version), 0));
  // Пустая или нечитаемая база и база новее кода: копия не нужна, дальше решает сам раннер (пробу на пустой базе он провести не может).
  if (state.safeMode || state.version === 0) return false;
  const stored = state.version;
  let applied = 0;
  const host: MigrationHost = {
    appliedCount: () => deps.host.appliedCount(),
    apply: (statements) => {
      applied = statements.length;
    },
  };
  const probe = runMigrations({ port: readOnlyProbe(deps.port), host, defs: deps.defs, now: deps.now });
  if (!probe.ok) throw new Error("probe_failed");
  if (probe.value.status !== "safe_mode" || probe.value.reason !== "backup_required") return false;
  let included = 0;
  for (let total = 0; included < deps.defs.length && total < applied; included += 1) total += (deps.defs[included] as MigrationDef).statements.length;
  return !deps.defs.slice(0, included).some((d) => d.group === "breaking" && d.version > stored);
}

/**
 * Копия до миграций. Любой отказ (нет пути, проверка не прошла, исключение порта или пробы) не прерывает запуск: раннер не пустит
 * группу без разрешения и вернёт `backup_required`. Текст исключения и хоста наружу не идёт — только код.
 */
function backupBeforeMigration(deps: StorageStartDeps): StartBackupInfo {
  if (deps.quarantine != null) return { status: "quarantined" };
  try {
    if (!copyNeeded(deps)) return { status: "not_needed" };
  } catch {
    return { status: "failed", code: "state_unreadable" };
  }
  const cfg = deps.backup;
  if (cfg === null) return { status: "not_configured" };
  if (cfg.path === undefined || cfg.path.trim() === "") return { status: "no_path" };
  try {
    const result = runBackup(
      { port: deps.port, files: cfg.files, now: deps.now, backupPath: cfg.path, pluginDirs: cfg.pluginDirs, safeMode: () => null, forbiddenLiterals: cfg.forbiddenLiterals },
      { defs: deps.defs },
    );
    if (!result.ok) return { status: "failed", code: result.error.code };
    return result.value.recorded ? { status: "done" } : { status: "failed", code: "not_recorded" };
  } catch {
    return { status: "failed", code: "copy_failed" };
  }
}

/**
 * Миграции → безопасный режим → единица работы → регистрация обработчиков (ADR-0003 §3 п.1–5).
 * Отказ миграции (`migration_failed`, `migration_modified`, исключение раннера) возвращается как `migration_failed`:
 * обработчики не регистрируются, плагин не становится ready. Нарушение замка миграций возвращается как есть.
 */
export function startStorage(deps: StorageStartDeps): StartResult<StartedStorage> {
  const backup = backupBeforeMigration(deps);
  const migrated = migrate(deps);
  if (!migrated.ok) return migrated;
  const runnerReason = safeModeReasonOf(migrated.value);
  const quarantined = deps.quarantine ?? null;
  const reason = runnerReason ?? quarantined;
  const outcome: MigrationOutcome = runnerReason === null && quarantined !== null ? { status: "safe_mode", schemaVersion: migrated.value.schemaVersion, reason: quarantined } : migrated.value;
  const safeMode = createSafeModeState(reason);
  const started: StartedStorage = { uow: createUnitOfWork(deps.port, safeMode.current), safeMode, outcome, backup };
  deps.register(started);
  return storageOk(started);
}
