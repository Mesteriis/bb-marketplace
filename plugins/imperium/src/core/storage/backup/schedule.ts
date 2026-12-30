// Расписание и давность копий (P8-02, ADR-0002 §4, ПТУ-9): ежедневно, пока есть активные кампании; перед `breaking`-группой
// (её открывает `meta.backup_verified_for_version`, run.ts) и перед обновлением плагина (версия схемы кода новее базы).
import type { SqlReader } from "../sql-port.ts";

/** ПТУ-9: давность проверенной копии, после которой показывается баннер, — 24 часа. */
export const DEFAULT_BACKUP_THRESHOLD_MS = 24 * 60 * 60 * 1000;

export interface BackupStatus {
  /** Время последней ПРОВЕРЕННОЙ копии, мс; `null` — не было или значение нечитаемо (fail-closed). */
  readonly lastVerifiedAt: number | null;
  readonly lastFile: string | null;
  readonly verifiedForVersion: number | null;
}

/** Читает запись о копии из `meta`; пустая база без `meta` — копий не было. Ничего не пишет. */
export function readBackupStatus(reader: SqlReader): BackupStatus {
  const none: BackupStatus = { lastVerifiedAt: null, lastFile: null, verifiedForVersion: null };
  if (!reader.get("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='meta'")) return none;
  const rows = reader.all<{ key: string; value: string }>(
    "SELECT key, value FROM meta WHERE key IN ('backup_last_verified_at','backup_last_file','backup_verified_for_version')",
  );
  const m = new Map(rows.map((r) => [r.key, r.value]));
  const int = (v: string | undefined): number | null => (v !== undefined && /^\d+$/.test(v) && Number.isSafeInteger(Number(v)) ? Number(v) : null);
  return { lastVerifiedAt: int(m.get("backup_last_verified_at")), lastFile: m.get("backup_last_file") ?? null, verifiedForVersion: int(m.get("backup_verified_for_version")) };
}

export interface Freshness {
  readonly lastVerifiedAt: number | null;
  readonly now: number;
  readonly thresholdMs?: number;
}

/** Свежая: проверенная копия есть, не из будущего и не старше порога (ровно порог — ещё свежая). */
export function isBackupFresh({ lastVerifiedAt, now, thresholdMs = DEFAULT_BACKUP_THRESHOLD_MS }: Freshness): boolean {
  if (lastVerifiedAt === null) return false;
  const age = now - lastVerifiedAt;
  return age >= 0 && age <= thresholdMs;
}

/** Копия по расписанию: только пока есть активные кампании и свежей копии нет. */
export function backupDue(input: Freshness & { readonly activeCampaigns: number }): boolean {
  return input.activeCampaigns > 0 && !isBackupFresh(input);
}

export interface StartCheck extends Freshness {
  readonly storedSchemaVersion: number;
  readonly knownSchemaVersion: number;
}

/**
 * Перед обновлением плагина: код знает схему новее базы (будут миграции) и свежей копии нет. Пустая база (версия 0) терять
 * нечего; база новее кода — безопасный режим, а не обновление.
 */
export function backupNeededBeforeStart(input: StartCheck): boolean {
  const upgrading = input.storedSchemaVersion > 0 && input.knownSchemaVersion > input.storedSchemaVersion;
  return upgrading && !isBackupFresh(input);
}
