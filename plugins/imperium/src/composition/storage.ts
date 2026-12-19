// Композиция хранилища (P3C-04, R-06(б)): связывает адаптер `bb.storage` с запуском хранилища и списком миграций.
// Файл без хост-кода (ADR-0007 п.3) и без операторов управления: только регистрации. Ветвления «миграции → безопасный режим →
// единица работы» — в src/adapters/bb/storage-start.ts. В server.ts не подключён: подключает P3D-01 вместе с карантином старта.
import { createHostSql, type SqlStorageSdk } from "../adapters/bb/storage.ts";
import { startStorage, type StartedStorage, type StartResult } from "../adapters/bb/storage-start.ts";
import { MIGRATION_DEFS } from "../core/storage/migrations/index.ts";
import type { StorageResult } from "../core/storage/sql-port.ts";

/**
 * Системные часы подставляются здесь, в композиции (ядро их не читает): время нужно сроку разрешения `breaking` по копии (ADR-0002 §3).
 * Результат — `StartResult` (несёт `cause` исключения, T213-M1) и одновременно `StorageResult`: потребители прежнего типа не меняются.
 * `bb` — только `storage`: остальное композиции хранилища не нужно. */
export const registerStorage = (
  bb: { readonly storage: SqlStorageSdk },
  register: (started: StartedStorage) => void,
): StartResult<StartedStorage> & StorageResult<StartedStorage> =>
  ((sql) => startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => Date.now(), backup: null, register }))(createHostSql(bb.storage));
