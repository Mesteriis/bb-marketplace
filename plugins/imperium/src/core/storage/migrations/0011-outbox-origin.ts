// Миграция 0011 (P3D-05c, диапазон дополнений ядра хранилища 0010–0096 — P3A): таблица происхождения намерений `outbox_origin`.
// Служебная, как `outbox` (D526): строка пишется той же транзакцией, что намерение. Внешних ключей нет, как у соседних таблиц.
// `version` — ПОРЯДКОВЫЙ номер выпуска: следующий после 7 (миграция 0321). Строка в индексе — отдельным коммитом (D810),
// migrations.lock и released-migrations — интегратор. ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const OUTBOX_ORIGIN_VERSION = 8;

const filled = (column: string) => `${column} TEXT CHECK (${column} IS NULL OR length(${column}) > 0)`;
/** Колонка заполнена тогда и только тогда, когда происхождение этого вида. */
const onlyFor = (column: string, kind: string) => `CHECK ((origin_kind = '${kind}') = (${column} IS NOT NULL))`;

export const OUTBOX_ORIGIN_MIGRATION: MigrationDef = {
  logical: "0011",
  version: OUTBOX_ORIGIN_VERSION,
  group: "additive",
  statements: [
    `CREATE TABLE outbox_origin (outbox_id TEXT NOT NULL PRIMARY KEY CHECK (length(outbox_id) > 0), origin_kind TEXT NOT NULL CHECK (origin_kind IN ('command','derived','internal')), ${filled("subject_kind")}, ${filled("subject_id")}, ${filled("command_id")}, ${filled("parent_outbox_id")}, ${filled("step")}, node_id TEXT NOT NULL CHECK (length(node_id) > 0), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL CHECK (length(created_by) > 0), ${onlyFor("subject_kind", "command")}, ${onlyFor("subject_id", "command")}, ${onlyFor("command_id", "command")}, ${onlyFor("parent_outbox_id", "derived")}, ${onlyFor("step", "internal")})`,
    schemaVersionStatement(OUTBOX_ORIGIN_VERSION),
  ],
};
