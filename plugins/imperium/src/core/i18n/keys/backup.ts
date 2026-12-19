// i18n area `backup` (owner: P8-02). Keys only; Russian strings live in src/ui/i18n/ru/backup.ts.
// Registered by the integrator (one line each in keys.ts and ru.ts, plus the area name in i18n.test.ts, README §2.3).
export const BACKUP_KEYS = [
  "backup.banner.never",
  "backup.banner.stale",
  "backup.banner.action",
] as const;

export type BackupKey = (typeof BACKUP_KEYS)[number];
