// Индекс миграций (владелец — P3A-04; интегратор при слиянии пакета добавляет одну строку: импорт файла и запись в список).
// Порядок записей = порядок выпуска и совпадает с migrations.lock; новые — только в конец, по возрастанию номера.
import { flattenMigrations, type MigrationDef } from "../migrate.ts";
import { INITIAL_MIGRATION } from "./0001-initial.ts";
import { NODE_KEYS_MIGRATION } from "./0101-node-keys.ts";
import { ADAPTER_CAPABILITY_MIGRATION } from "./0010-adapter-capability.ts";

export const MIGRATION_DEFS: readonly MigrationDef[] = [INITIAL_MIGRATION, NODE_KEYS_MIGRATION, ADAPTER_CAPABILITY_MIGRATION];

/** Плоский список операторов: индекс хоста = позиция. */
export const MIGRATIONS: readonly string[] = flattenMigrations(MIGRATION_DEFS);

/** Версия схемы, которую знает этот код. */
export const KNOWN_SCHEMA_VERSION: number = MIGRATION_DEFS.reduce((max, d) => Math.max(max, d.version), 0);
