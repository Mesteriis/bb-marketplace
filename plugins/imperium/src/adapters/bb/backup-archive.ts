import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { checkOutsidePlugin } from "../../core/storage/backup/paths.ts";
import { backupFileName, MAX_BACKUP_NOW, runBackup } from "../../core/storage/backup/run.ts";
import { GIB, type BackupSizes } from "../../core/domain/storage-sizes.ts";
import { DEFAULT_BACKUP_THRESHOLD_MS } from "../../core/storage/backup/schedule.ts";
import { backupFail, backupOk, type BackupDeps, type BackupRecord } from "../../core/storage/backup/types.ts";
import type { MigrationDef } from "../../core/storage/migrate.ts";
import { restoreBackup } from "./backup-restore.ts";
import { createBackupFiles, createBackupSql } from "./backup.ts";

const Entry = z.object({
  kind: z.enum(["daily", "manual", "migration", "safety"]).optional(),
  name: z.string().max(120), at: z.number().int().min(0).max(MAX_BACKUP_NOW), version: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/), size: z.number().int().positive().optional(), order: z.number().int().positive().optional(), damaged: z.literal(true).optional(),
});
export type BackupEntry = z.infer<typeof Entry> & { readonly order: number };
const MAX_ENTRIES = 10_000;
const Catalogue = z.array(Entry).max(MAX_ENTRIES);
const MAX_INDEX_BYTES = 4_000_000;

export const BACKUP_RETENTION = 7;
export const BackupRetention = z.number().int().min(1).max(100);

export interface BackupArchiveDeps extends Pick<BackupDeps, "port" | "now" | "pluginDirs" | "safeMode" | "forbiddenLiterals"> {
  readonly path: string;
  readonly keep: number;
  readonly defs?: readonly MigrationDef[];
  readonly log?: (line: string) => void;
}

// Индекс содержит только имена и отпечатки проверенных копий. Секреты и содержимое базы сюда не попадают.
function indexPath(dir: string, instance: string): string {
  const key = createHash("sha256").update(instance).digest("hex");
  return join(dir, `.imperium-${key}.json`);
}

function readIndex(dir: string, instance: string): BackupEntry[] {
  let fd: number;
  try {
    fd = openSync(indexPath(dir, instance), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  try {
    const metadata = fstatSync(fd);
    if (!metadata.isFile() || metadata.nlink !== 1 || metadata.size > MAX_INDEX_BYTES) throw new Error("Недопустимый индекс копий");
    const raw = readFileSync(fd, "utf8");
    const entries = Catalogue.parse(JSON.parse(raw));
    return entries
      .map((entry, i) => ({ ...entry, order: entry.order ?? entries.length - i }))
      .filter(({ name, at, version }) => name.replace(/-n[1-9]\d{0,2}\.db$/, ".db") === backupFileName(instance, version, at))
      .sort((a, b) => b.order - a.order);
  } finally {
    closeSync(fd);
  }
}

function writeIndex(dir: string, instance: string, entries: readonly BackupEntry[]): void {
  const data = JSON.stringify(entries);
  if (entries.length > MAX_ENTRIES || Buffer.byteLength(data) > MAX_INDEX_BYTES) throw new Error("Индекс копий переполнен");
  const temp = mkdtempSync(join(dir, ".imperium-index-"));
  try {
    const path = join(temp, "index");
    writeFileSync(path, data, { mode: 0o600, flag: "wx", flush: true });
    renameSync(path, indexPath(dir, instance));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function matchesFile(files: BackupDeps["files"], path: string, entry: BackupEntry): boolean {
  const info = files.inspect(path);
  if (info.kind !== "file" || info.nlink !== 1 || entry.size === undefined) return false;
  try {
    return files.size(path) === entry.size && files.sha256(path, info.identity) === entry.sha256
      && files.inspect(path).identity === info.identity;
  } catch {
    return false;
  }
}

type CopyKind = NonNullable<BackupEntry["kind"]>;
type ArchiveFiles = BackupDeps["files"];
type MeasuredCopy = BackupEntry & { readonly bytes: number };

function collect(files: ArchiveFiles, dir: string, entries: readonly BackupEntry[]): MeasuredCopy[] {
  return entries.flatMap((entry) => {
    const path = join(dir, entry.name);
    const info = files.inspect(path);
    if (info.kind !== "file" || info.nlink !== 1) return [];
    return [{ ...entry, bytes: files.size(path) }];
  });
}

const totalBytes = (entries: readonly MeasuredCopy[]): number => entries.reduce((sum, entry) => sum + entry.bytes, 0);

// У старых записей без назначения нельзя безопасно отличить ручную копию от суточной.
const protectedCopy = ({ kind }: BackupEntry) => kind !== "daily" && kind !== "safety";
const BACKUP_BUDGET = 5 * GIB;

function trim(files: ArchiveFiles, dir: string, entries: readonly MeasuredCopy[], keep: number, preserve?: string) {
  let total = totalBytes(entries);
  const bySize = total > BACKUP_BUDGET;
  const verified = entries.filter((entry) => !entry.damaged);
  let count = verified.length;
  const damaged = entries.find((entry) => entry.damaged);
  const recent = verified.slice(0, bySize ? 3 : 1);
  const candidates = entries.filter((entry) =>
    entry.name !== preserve && entry !== damaged && !protectedCopy(entry) && !recent.includes(entry));
  const removed = new Set<string>();
  let deleted = 0;
  for (const entry of candidates.reverse()) {
    if (!entry.damaged && (bySize ? total <= BACKUP_BUDGET : count <= keep)) continue;
    const path = join(dir, entry.name);
    if (matchesFile(files, path, entry)) {
      files.remove(path);
      deleted += 1;
    }
    // Файл с другим отпечатком больше не считается нашей копией.
    total -= entry.bytes;
    count -= Number(!entry.damaged);
    removed.add(entry.name);
  }
  return { removed, deleted, bySize, aboveBudget: total > BACKUP_BUDGET };
}

function applyRetention(files: ArchiveFiles, dir: string, copy: BackupRecord, kind: CopyKind, deps: BackupArchiveDeps, preserve?: string): void {
  const old = readIndex(dir, copy.instanceUuid);
  const known = old.find(({ name, sha256 }) => name === copy.name && sha256 === copy.sha256);
  const order = known?.order ?? (old[0]?.order ?? 0) + 1;
  const entries = old.filter(({ name }) => name !== copy.name);
  entries.push({ name: copy.name, at: copy.verifiedAt, version: copy.schemaVersion, sha256: copy.sha256, size: copy.size, order, damaged: copy.damaged, kind });
  entries.sort((a, b) => b.order - a.order);
  // Новая копия доступна в каталоге и при сбое очистки. Отсутствующие файлы исключаются при чтении.
  const measured = collect(files, dir, entries);
  const present = new Set(measured.map(({ name }) => name));
  const indexed = entries.filter((entry) => protectedCopy(entry) || present.has(entry.name));
  writeIndex(dir, copy.instanceUuid, indexed);
  const rotation = trim(files, dir, measured, deps.keep, preserve);
  if (rotation.deleted > 0) {
    deps.log?.(`Ротация резервных копий ${rotation.bySize ? "по объёму (5 ГиБ)" : "по числу копий"}: удалено ${rotation.deleted}.`);
  }
  if (rotation.aboveBudget) deps.log?.("Копии занимают больше 5 ГиБ. Сохранены защищённые и последние проверенные копии.");
  if (rotation.removed.size > 0) writeIndex(dir, copy.instanceUuid, indexed.filter(({ name }) => !rotation.removed.has(name)));
}

export function createBackupArchive(deps: BackupArchiveDeps) {
  const files = createBackupFiles();
  const backup = createBackupSql(deps.port);
  const destination = () => checkOutsidePlugin(deps.path, deps.pluginDirs, files);
  const record = (copy: BackupRecord, kind: CopyKind, preserve?: string) => {
    const dir = destination();
    if (!dir.ok) throw new Error(dir.error.message);
    applyRetention(files, dir.value, copy, kind, deps, preserve);
  };
  const entries = (dir: string): BackupEntry[] => {
    const instance = deps.port.get<{ value: string }>("SELECT value FROM meta WHERE key = 'instance_uuid'")?.value;
    return instance ? readIndex(dir, instance) : [];
  };
  const measured = () => {
    const dir = destination();
    if (!dir.ok) throw new Error(dir.error.message);
    return collect(files, dir.value, entries(dir.value));
  };
  const snapshot = () => {
    const copies = measured();
    const oldest = copies.at(-1);
    const sizes: BackupSizes = { totalBytes: totalBytes(copies), oldest: oldest ? { at: oldest.at, bytes: oldest.bytes } : null };
    return { copies, sizes };
  };
  const list = (): BackupEntry[] => measured();
  const sizes = () => snapshot().sizes;
  const io = { ...deps, backup, files, backupPath: deps.path };
  const make = (kind: CopyKind, preserve?: string) => {
    const result = runBackup(io, { defs: deps.defs, distinct: true, keepDamagedJournal: preserve !== undefined });
    if (!result.ok) return result;
    try {
      record(result.value, kind, preserve);
      return result;
    } catch {
      return backupFail("record_failed", "Копия проверена, но список резервных копий не удалось обновить.");
    }
  };
  const daily = () => {
    const dir = destination();
    if (!dir.ok) return dir;
    const last = entries(dir.value)[0];
    const age = last === undefined ? -1 : deps.now() - last.at;
    if (last && !last.damaged && age >= 0 && age < DEFAULT_BACKUP_THRESHOLD_MS && matchesFile(files, join(dir.value, last.name), last)) return undefined;
    return make("daily");
  };
  const restore = (name: string, fingerprint?: string) => {
    const dir = destination();
    if (!dir.ok) return dir;
    const entry = list().find((copy) => copy.name === name);
    if (!entry || (fingerprint !== undefined && fingerprint !== entry.sha256)) return backupFail("not_recorded", "Этой копии больше нет в списке. Обновите список.");
    if (entry.damaged) return backupFail("journal_invalid", "Это страховочная копия с повреждённым журналом. Выберите проверенную копию.");
    let saved: BackupRecord | undefined;
    const answer = restoreBackup(io, join(dir.value, entry.name), entry.name, entry.sha256, () => {
      const result = make("safety", name);
      if (result.ok) saved = result.value;
      return result;
    });
    try {
      if (saved && answer.ok && !answer.value.warning) record(saved, "safety");
      return answer;
    } catch {
      return answer.ok ? backupOk({ warning: "Копия восстановлена. Список резервных копий не удалось сократить до установленного числа." }) : answer;
    }
  };
  return { list, sizes, snapshot, make: () => make("manual"), daily, recordMigration: (copy: BackupRecord) => record(copy, "migration"), restore, path: deps.path, files, backup, destination, pluginDirs: deps.pluginDirs, forbiddenLiterals: deps.forbiddenLiterals };
}
