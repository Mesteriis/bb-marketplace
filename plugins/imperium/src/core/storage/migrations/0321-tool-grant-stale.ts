// Миграция 0321 (P6A-05, владелец диапазона 0300–0339 — P6A; D493): таблица отметок устаревших прав `tool_grant_stale`.
// Колонка `state` у `tool_grant` не добавляется: ADD COLUMN ставит её после колонок аудита и краснит schema-columns.test.ts
// (файл P3A). `tool_grant` не меняется; строка отметки не удаляется. Внешних ключей нет, как и у соседних таблиц.
// `version` — ПОРЯДКОВЫЙ номер выпуска: следующий после 6 (миграция 0402). Регистрацию в индексе и migrations.lock
// делает интегратор. ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const TOOL_GRANT_STALE_VERSION = 7;

export const TOOL_GRANT_STALE_MIGRATION: MigrationDef = {
  logical: "0321",
  version: TOOL_GRANT_STALE_VERSION,
  group: "additive",
  statements: [
    `CREATE TABLE tool_grant_stale (grant_id TEXT NOT NULL PRIMARY KEY CHECK (length(grant_id) > 0), reason TEXT NOT NULL CHECK (reason IN ('changed','removed')), observed_hash TEXT, at INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL CHECK (length(created_by) > 0))`,
    schemaVersionStatement(TOOL_GRANT_STALE_VERSION),
  ],
};
