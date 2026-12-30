import { basename, dirname, join } from "node:path";
import type { PluginSettingValue } from "@get-bb/plugin-sdk";
import type { SafeModeReason } from "../../core/storage/safe-mode.ts";
import type { SqlPort } from "../../core/storage/sql-port.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { createArtifactDir, type ArtifactDirSdk } from "./artifact-dir.ts";
import { resolvePluginDirs } from "./backup.ts";
import { BACKUP_RETENTION, BackupRetention, createBackupArchive } from "./backup-archive.ts";
import type { SecretSettingsSdk } from "./credential-store.ts";
import type { StartBackupConfig } from "./storage-start.ts";

export const BACKUP_SETTINGS = {
  backupDaily: { type: "boolean", label: "Создавать резервную копию ежедневно", default: true },
  backupPath: { type: "string", label: "Каталог резервных копий", description: "Абсолютный путь вне каталога плагина. Пустое поле оставляет каталог по умолчанию.", default: "" },
  backupKeep: { type: "number", label: "Сколько резервных копий хранить", default: BACKUP_RETENTION, experimental_schema: BackupRetention },
} as const;

export function backupConfig(storage: ArtifactDirSdk, settings: SecretSettingsSdk, initial: Readonly<Record<string, PluginSettingValue | undefined>>, literals: () => readonly string[], log: (line: string) => void) {
  const pluginDirs = resolvePluginDirs(createArtifactDir(storage));
  const plugin = pluginDirs[1];
  const fallback = plugin ? join(dirname(plugin), `${basename(plugin)}-backups`) : "";
  let values = initial;
  settings.onChange?.((next) => { values = next; });
  const open = (port: SqlPort, safeMode: () => SafeModeReason | null) => {
    const parsed = BackupRetention.safeParse(values.backupKeep);
    const path = String(values.backupPath ?? "").trim() || fallback;
    return createBackupArchive({ port, path, pluginDirs, now: Date.now, keep: parsed.success ? parsed.data : BACKUP_RETENTION, safeMode, defs: MIGRATION_DEFS, forbiddenLiterals: literals, log });
  };
  return { open, enabled: () => values.backupDaily !== false };
}

export type BackupConfig = ReturnType<typeof backupConfig>;

export function forMigration(port: SqlPort, config: BackupConfig): StartBackupConfig {
  const archive = config.open(port, () => null);
  return { path: archive.path, files: archive.files, pluginDirs: archive.pluginDirs, beforeEveryMigration: true, record: archive.recordMigration, forbiddenLiterals: archive.forbiddenLiterals };
}

export function backupStorage(port: SqlPort, config?: BackupConfig) {
  if (!config) return { backup: null };
  return { backup: forMigration(port, config), archive: (safeMode: () => SafeModeReason | null) => config.open(port, safeMode), daily: config.enabled };
}
