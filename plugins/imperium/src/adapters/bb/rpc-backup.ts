import type { StorageSizes } from "../../core/domain/storage-sizes.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import { canonicalJson } from "../../core/storage/hash-chain.ts";
import { backupFail } from "../../core/storage/backup/types.ts";
import { panelEvidence, type RpcMethod } from "./panel.ts";
import { backupRestoreBlocked } from "./backup-restore.ts";
import type { PublicTransportsContext } from "./imperium-start.ts";

const unavailable = () => backupFail("restore_failed", "Хранилище резервных копий недоступно.");
const active = () => backupFail("restore_active", "Сначала остановите работающие заявки и дождитесь завершения их попыток.");

export function startupIssue(backup: PublicTransportsContext["startupBackup"]): string | undefined {
  switch (backup?.status) {
    case "no_path": return "Для копии перед обновлением схемы нужен каталог резервных копий.";
    case "not_configured": return "Копирование перед обновлением схемы не настроено.";
    case "failed":
      if (backup.code === "path_not_absolute") return "Для копии перед обновлением схемы укажите абсолютный путь.";
      if (backup.code === "path_inside_plugin") return "Для копии перед обновлением схемы выберите каталог вне плагина.";
      if (backup.code === "journal_invalid") return "Обновление схемы ждёт. В копии обнаружена повреждённая цепочка журнала.";
      if (backup.code === "copy_failed") return "Обновление схемы ждёт. Не удалось записать копию. Проверьте свободное место и права на каталог.";
      return `Обновление схемы ждёт. Проверенная копия не создана (${backup.code}).`;
    default: return undefined;
  }
}

function databaseSize(reader: SqlReader): number | null {
  try {
    return reader.get<{ bytes: number }>("SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()")?.bytes ?? null;
  } catch {
    return null;
  }
}

export function readStorageSizes(reader: SqlReader, archive: PublicTransportsContext["archive"]): StorageSizes {
  const databaseBytes = databaseSize(reader);
  try {
    return { databaseBytes, backups: archive?.().sizes() ?? null };
  } catch {
    return { databaseBytes, backups: null };
  }
}

export function backupList(context: PublicTransportsContext, allowed: () => boolean): RpcMethod {
  return () => {
    const archive = allowed() && !context.stopping() ? context.archive?.() : undefined;
    if (!archive) return unavailable();
    const path = archive.destination();
    if (!path.ok) return path;
    const { version, databaseBytes } = context.storage.uow.read((reader) => ({
      version: reader.get<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_version'")?.value,
      databaseBytes: databaseSize(reader),
    }));
    const { copies, sizes: backups } = archive.snapshot();
    return { ok: true, value: {
      path: path.value, sizes: { databaseBytes, backups }, startupIssue: startupIssue(context.startupBackup),
      copies: copies.map(({ name, at, version: schema, damaged }) => ({ name, at, damaged, compatible: !damaged && String(schema) === version })),
    } };
  };
}

export function backupRpc(context: PublicTransportsContext): Record<"backup.list" | "backup.make" | "backup.restore", RpcMethod> {
  const owner = () => context.boundary?.panelOwner(panelEvidence(context)) !== undefined;
  const opened = () => owner() && !context.stopping() ? context.archive?.() : undefined;
  const make: RpcMethod = () => {
    const result = opened()?.make();
    if (!result) return unavailable();
    return result.ok ? { ok: true } : result;
  };
  const restore: RpcMethod = async ({ name }, signal) => {
    const selected = opened()?.list().find((entry) => entry.name === name);
    if (!selected) return unavailable();
    if (selected.damaged) return backupFail("journal_invalid", "Это страховочная копия с повреждённым журналом. Выберите проверенную копию.");
    if (context.storage.safeMode.current() !== null) return unavailable();
    const version = context.storage.uow.read((rd) => rd.get<{ value: string }>("SELECT value FROM meta WHERE key = 'schema_version'")?.value);
    if (String(selected.version) !== version) return backupFail("meta_mismatch", "У копии другая версия схемы. Требуется согласованный откат пакета и базы.");
    if (context.storage.uow.read(backupRestoreBlocked)) return active();
    const answer = await context.presence.ask(canonicalJson({ name: selected.name, sha256: selected.sha256 }), `Империум: восстановить копию от ${new Date(selected.at).toLocaleString("ru-RU")}`, signal);
    if (answer !== "confirmed") return backupFail("restore_failed", "Восстановление требует подтверждения в системном окне владельца.");
    if (signal?.aborted || context.stopping()) return unavailable();
    const result = await context.restoreArchive?.(selected.name, selected.sha256, signal);
    if (!result) return unavailable();
    if (!result.ok || result.value.warning) return result;
    return { ok: true };
  };
  return { "backup.list": backupList(context, owner), "backup.make": make, "backup.restore": restore };
}
