// Резервная копия (P8-02, ADR-0002 §4): копия рабочей базы во внешний каталог `backup.path` через узкий порт копии
// `BackupSqlPort` (P8-02d: операторов копии здесь нет), затем проверка (verify.ts). Только после успешной проверки в `meta` пишется запись о копии: четвёрка ключей `backup_*`
// вместе, а `backup_verified_for_version` — версия первой ЗАБЛОКИРОВАННОЙ `breaking`-группы, которую ядро вычисляет из
// `defs` само (от вызывающего не принимается). Нет заблокированной группы — разрешения нет, старое снимается.
// Срок разрешения проверяет раннер (P3A-04f), не этот файл. Перед записью каждое значение четвёрки проверяет `validateBackupMeta`
// (P8-02c): значение, которое отвергает `putMeta`, в базу не попадает (`record_failed` с причиной проверки).
// Единственное исключение (P8-02): в безопасном режиме с причиной `backup_required` — и только в нём — `runBackup` после
// успешной проверки копии пишет одной транзакцией порта ключи `meta.backup_last_file`, `backup_last_sha256`,
// `backup_last_verified_at`, `backup_verified_for_version`; при `schema_too_new`, `schema_unreadable` и причинах карантина
// эта запись запрещена (копию делать можно, записи о ней нет). (Формулировка ревью T253, R-01.)
// При запрещённом режиме копия создаётся и проверяется, `meta` не трогается, результат несёт `recorded: false`.
// Режим читается перед записью. Запускать вне транзакции: копирование и подключение копии внутри неё SQLite запрещает (`copy_failed`).
// Время запуска `now()` проверяется ПЕРВЫМ шагом (P8-02d, T425 R-02): вне допустимого — результат-отказ, не исключение.
import { validateBackupMeta } from "../meta.ts";
import { checkOutsidePlugin } from "./paths.ts";
import { readSourceFacts, verifyBackup } from "./verify.ts";
import type { MigrationDef } from "../migrate.ts";
import { backupFail, backupOk, type BackupDeps, type BackupRecord, type BackupResult, type SnapshotFacts } from "./types.ts";

export interface RunOptions {
  /** Определения миграций: из них ядро вычисляет версию, для которой копия даёт разрешение. Без них разрешения нет. */
  readonly defs?: readonly MigrationDef[];
  readonly distinct?: boolean;
  readonly keepDamagedJournal?: boolean;
}

const allowsRecord = (reason: string | null): boolean => reason === null || reason === "backup_required";

/** Версия первой `breaking`-группы новее `current` — единственная, которую раннер ещё не пустит без копии. */
function nextBreakingVersion(defs: readonly MigrationDef[], current: number): number | null {
  const next = defs.filter((d) => d.group === "breaking" && d.version > current).map((d) => d.version);
  return next.length === 0 ? null : Math.min(...next);
}

const stamp = (ms: number): string => new Date(ms).toISOString().replace(/[-:.]/g, "");

export function backupFileName(instanceUuid: string, schemaVersion: number, now: number): string {
  const short = instanceUuid.replace(/[^A-Za-z0-9]/g, "").slice(0, 8) || "node";
  return `imperium-${short}-${stamp(now)}-v${schemaVersion}.db`;
}

/** Часы могут вернуться к уже использованной отметке. Существующий файл оставляем на месте. */
function freeName(files: BackupDeps["files"], dir: string, base: string): string {
  let name = base;
  for (let suffix = 1; suffix <= 500 && files.exists(`${dir}/${name}`); suffix += 1) {
    name = base.replace(/\.db$/, `-n${suffix}.db`);
  }
  return name;
}

/** Конец 9999 года UTC (`9999-12-31T23:59:59.999Z`): дальше год в имени файла перестаёт быть четырёхзначным. */
export const MAX_BACKUP_NOW = 253402300799999;

const nowAllowed = (now: number): boolean => Number.isSafeInteger(now) && now >= 0 && now <= MAX_BACKUP_NOW;

function badNow(now: number): BackupResult<never> {
  return backupFail(
    "record_failed",
    `Время запуска копии «${String(now)}» недопустимо: нужно целое число миллисекунд от 0 до ${MAX_BACKUP_NOW} (конец 9999 года UTC). Копия не сделана.`,
    "meta_backup_value",
  );
}

interface Planned {
  readonly dir: string;
  readonly facts: SnapshotFacts;
  readonly forVersion: number | null;
  readonly name: string;
  readonly file: string;
}

/** Шаги до копирования: путь вне плагина, факты источника, имя файла. Файл уже есть — отказ (не перезаписывается). */
function planBackup(deps: BackupDeps, options: RunOptions, now: number): BackupResult<Planned> {
  const dir = checkOutsidePlugin(deps.backupPath, deps.pluginDirs, deps.files);
  if (!dir.ok) return dir;
  const facts = readSourceFacts(deps.port);
  if (facts === null) return backupFail("source_unreadable", "Рабочая база не читается (нет версии схемы или идентичности экземпляра): копия не сделана.");
  const forVersion = options.defs === undefined ? null : nextBreakingVersion(options.defs, facts.schemaVersion);
  const base = backupFileName(facts.instanceUuid, facts.schemaVersion, now);
  const name = options.distinct ? freeName(deps.files, dir.value, base) : base;
  const file = `${dir.value}${dir.value.endsWith("/") ? "" : "/"}${name}`;
  if (deps.files.exists(file)) return backupFail("file_exists", `Файл копии ${name} уже есть: он не перезаписан. Повторите позже.`);
  return backupOk({ dir: dir.value, facts, forVersion, name, file });
}

/** Копирование в `file`; сбой — файл удалён, `copy_failed`. Предупреждения о правах каталога возвращаются при успехе. */
function copyDatabase(deps: BackupDeps, plan: Planned): BackupResult<BackupRecord["warnings"]> {
  const { files } = deps;
  const existingMode = files.directoryMode(plan.dir);
  const warnings: BackupRecord["warnings"] = existingMode !== null && (existingMode & 0o077) !== 0 ? ["directory_mode_wide"] : [];
  try {
    if (existingMode === null) files.makeDirectory(plan.dir, 0o700);
    files.reserve?.(plan.file);
  } catch {
    return backupFail("copy_failed", "Не удалось зарезервировать файл копии. Проверьте права на каталог и свободное место.");
  }
  try {
    deps.backup.vacuumInto(plan.file);
    files.restrictFile(plan.file);
  } catch {
    files.remove(plan.file);
    return backupFail("copy_failed", "Копию сделать не удалось (копирование отклонено: возможно, идёт транзакция, нет места или нет прав на каталог).");
  }
  return backupOk(warnings);
}

export function runBackup(deps: BackupDeps, options: RunOptions = {}): BackupResult<BackupRecord> {
  const now = deps.now();
  if (!nowAllowed(now)) return badNow(now);
  const planned = planBackup(deps, options, now);
  if (!planned.ok) return planned;
  const plan = planned.value;
  const copied = copyDatabase(deps, plan);
  if (!copied.ok) return copied;
  const verified = verifyBackup(deps, { file: plan.file, expected: plan.facts, keepDamagedJournal: options.keepDamagedJournal });
  if (!verified.ok) {
    deps.files.remove(plan.file);
    return verified;
  }
  const record: BackupRecord = {
    file: plan.file, name: plan.name, sha256: verified.value.sha256, size: verified.value.size, verifiedAt: now,
    schemaVersion: plan.facts.schemaVersion, instanceUuid: plan.facts.instanceUuid, counts: verified.value.counts,
    forVersion: plan.forVersion, warnings: copied.value, recorded: false,
  };
  if (verified.value.damaged) return backupOk({ ...record, damaged: true, forVersion: null });
  if (!allowsRecord(deps.safeMode())) return backupOk({ ...record, forVersion: null });
  return recordBackup(deps, record, now);
}

/** Запись о проверенной копии: закрытый список ключей строит только этот файл, каждое значение проверяет `validateBackupMeta` ДО транзакции (P8-02c). */
function recordBackup(deps: BackupDeps, record: BackupRecord, now: number): BackupResult<BackupRecord> {
  const { forVersion } = record;
  const entries: ReadonlyArray<readonly [string, string]> = [
    ["backup_last_file", record.name],
    ["backup_last_sha256", record.sha256],
    ["backup_last_verified_at", String(now)],
    ...(forVersion === null ? [] : ([["backup_verified_for_version", String(forVersion)]] as const)),
  ];
  for (const [key, value] of entries) {
    const check = validateBackupMeta(key, value);
    if (!check.ok) {
      return backupFail("record_failed", `Копия сделана и проверена, но запись о ней не сохранена: ${check.message} Разрешение на миграцию не выдано.`, check.reason);
    }
  }
  try {
    deps.port.transaction(() => {
      for (const [key, value] of entries) writeMeta(deps, key, value, now);
      if (forVersion === null) deps.port.run("DELETE FROM meta WHERE key = 'backup_verified_for_version'");
    });
  } catch {
    return backupFail("record_failed", "Копия сделана и проверена, но запись о ней в базу не сохранена: разрешение на миграцию не выдано.");
  }
  return backupOk({ ...record, recorded: true });
}

function writeMeta(deps: BackupDeps, key: string, value: string, now: number): void {
  deps.port.run(
    "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'backup') " +
      "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [key, value, now, now],
  );
}
