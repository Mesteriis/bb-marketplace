// Баннер «нет свежей копии» (P8-02, ADR-0002 §4). Решает только «показывать ли и почему»; текст — по ключу i18n области `backup`.
import { DEFAULT_BACKUP_THRESHOLD_MS, isBackupFresh } from "./schedule.ts";

export interface BannerInput {
  readonly lastVerifiedAt: number | null;
  readonly now: number;
  readonly thresholdMs?: number;
  readonly activeCampaigns: number;
  /** Безопасный режим `backup_required`: копия нужна для обновления схемы, даже если кампаний нет. */
  readonly backupRequired: boolean;
}

export type BackupBannerKey = "backup.banner.never" | "backup.banner.stale";
export type BackupBanner =
  | { readonly visible: false }
  | { readonly visible: true; readonly reason: "never" | "stale"; readonly key: BackupBannerKey; readonly ageMs: number | null };

export function backupBanner(input: BannerInput): BackupBanner {
  const { lastVerifiedAt, now } = input;
  const relevant = input.activeCampaigns > 0 || input.backupRequired;
  if (!relevant || isBackupFresh({ lastVerifiedAt, now, thresholdMs: input.thresholdMs ?? DEFAULT_BACKUP_THRESHOLD_MS })) return { visible: false };
  if (lastVerifiedAt === null) return { visible: true, reason: "never", key: "backup.banner.never", ageMs: null };
  return { visible: true, reason: "stale", key: "backup.banner.stale", ageMs: Math.max(0, now - lastVerifiedAt) };
}
