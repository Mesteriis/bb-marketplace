// Композиция хранилища (P3C-04, R-06(б)): связывает адаптер `bb.storage` с запуском хранилища и списком миграций.
// Файл без хост-кода (ADR-0007 п.3) и без операторов управления: только регистрации. Ветвления «миграции → безопасный режим →
// единица работы» — в src/adapters/bb/storage-start.ts.
import { createHostSql, type SqlStorageSdk } from "../adapters/bb/storage.ts";
import { startStorage, type StartedStorage, type StartResult, type StorageStartDeps } from "../adapters/bb/storage-start.ts";
import { backupStorage, type BackupConfig } from "../adapters/bb/backup-start.ts";
import { MIGRATION_DEFS } from "../core/storage/migrations/index.ts";
import type { StorageResult } from "../core/storage/sql-port.ts";

/** Толчки окну; хост без них сигнала не получает, а догоняет опросом. */
type Realtime = { publish(channel: string, payload: Record<string, never>): unknown };

/**
 * Системные часы подставляются здесь, в композиции (ядро их не читает): время нужно сроку разрешения `breaking` по копии (ADR-0002 §3).
 * Результат — `StartResult` (несёт `cause` исключения, T213-M1) и одновременно `StorageResult`: потребители прежнего типа не меняются.
 * `bb` — `storage` и толчки окну: остальное композиции хранилища не нужно. */
export const registerStorage = (
  bb: { readonly storage: SqlStorageSdk; readonly realtime?: Realtime },
  register: (started: StartedStorage) => void,
  /** Итог предварительной проверки экземпляра. */
  quarantine: StorageStartDeps["quarantine"] = null,
  /** Очиститель единицы работы (P7-08b). */
  sanitizer?: StorageStartDeps["sanitizer"],
  backups?: BackupConfig,
): StartResult<StartedStorage> & StorageResult<StartedStorage> =>
  ((sql) => startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => Date.now(), ...backupStorage(sql.port, backups), quarantine, register, sanitizer, publish: (channel, payload) => bb.realtime?.publish(channel, payload) }))(createHostSql(bb.storage));
