// Резервная копия (P8-02, ADR-0002 §4): `VACUUM INTO` через handle адаптера во внешний каталог `backup.path`, затем проверка
// через `ATTACH` (verify.ts). Только после успешной проверки в `meta` пишется запись о копии: четвёрка ключей `backup_*`
// вместе, а `backup_verified_for_version` — версия первой ЗАБЛОКИРОВАННОЙ `breaking`-группы, которую ядро вычисляет из
// `defs` само (от вызывающего не принимается). Нет заблокированной группы — разрешения нет, старое снимается.
// Срок разрешения проверяет раннер (P3A-04f), не этот файл.
// Единственное исключение (P8-02): в безопасном режиме с причиной `backup_required` — и только в нём — `runBackup` после
// успешной проверки копии пишет одной транзакцией порта ключи `meta.backup_last_file`, `backup_last_sha256`,
// `backup_last_verified_at`, `backup_verified_for_version`; при `schema_too_new`, `schema_unreadable` и причинах карантина
// эта запись запрещена (копию делать можно, записи о ней нет). (Формулировка ревью T253, R-01.)
// При запрещённом режиме копия создаётся и проверяется, `meta` не трогается, результат несёт `recorded: false`.
// Режим читается перед записью. Запускать вне транзакции: `VACUUM` и `ATTACH` внутри неё SQLite запрещает (`copy_failed`).
import { checkOutsidePlugin } from "./paths.ts";
import { readSourceFacts, verifyBackup } from "./verify.ts";
import type { MigrationDef } from "../migrate.ts";
import { backupFail, backupOk, type BackupDeps, type BackupRecord, type BackupResult } from "./types.ts";

export interface RunOptions {
  /** Определения миграций: из них ядро вычисляет версию, для которой копия даёт разрешение. Без них разрешения нет. */
  readonly defs?: readonly MigrationDef[];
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

export function runBackup(deps: BackupDeps, options: RunOptions = {}): BackupResult<BackupRecord> {
  const { port, files } = deps;
  const dir = checkOutsidePlugin(deps.backupPath, deps.pluginDirs, files);
  if (!dir.ok) return dir;
  const facts = readSourceFacts(port);
  if (facts === null) return backupFail("source_unreadable", "Рабочая база не читается (нет версии схемы или идентичности экземпляра): копия не сделана.");
  const forVersion = options.defs === undefined ? null : nextBreakingVersion(options.defs, facts.schemaVersion);
  const now = deps.now();
  const name = backupFileName(facts.instanceUuid, facts.schemaVersion, now);
  const file = `${dir.value}${dir.value.endsWith("/") ? "" : "/"}${name}`;
  if (files.exists(file)) return backupFail("file_exists", `Файл копии ${name} уже есть: он не перезаписан. Повторите позже.`);
  const existingMode = files.directoryMode(dir.value);
  const warnings: BackupRecord["warnings"] = existingMode !== null && (existingMode & 0o077) !== 0 ? ["directory_mode_wide"] : [];
  try {
    if (existingMode === null) files.makeDirectory(dir.value, 0o700);
    port.run("VACUUM INTO ?", [file]);
    files.restrictFile(file);
  } catch {
    files.remove(file);
    return backupFail("copy_failed", "Копию сделать не удалось (VACUUM INTO отклонён: возможно, идёт транзакция, нет места или нет прав на каталог).");
  }
  const verified = verifyBackup(deps, { file, expected: facts });
  if (!verified.ok) {
    files.remove(file);
    return verified;
  }
  const record: BackupRecord = {
    file, name, sha256: verified.value.sha256, size: verified.value.size, verifiedAt: now,
    schemaVersion: facts.schemaVersion, instanceUuid: facts.instanceUuid, counts: verified.value.counts, forVersion, warnings, recorded: false,
  };
  if (!allowsRecord(deps.safeMode())) return backupOk({ ...record, forVersion: null });
  try {
    port.transaction(() => {
      writeMeta(deps, "backup_last_file", name, now);
      writeMeta(deps, "backup_last_sha256", record.sha256, now);
      writeMeta(deps, "backup_last_verified_at", String(now), now);
      if (forVersion === null) port.run("DELETE FROM meta WHERE key = 'backup_verified_for_version'");
      else writeMeta(deps, "backup_verified_for_version", String(forVersion), now);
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
