// Миграция 0341 (P3D-11, диапазон P6B 0340–0379): реестр постоянных идентификаторов исполнителей `executor_identity`.
// Строки только добавляются: правка, удаление и замещение (`INSERT OR REPLACE` не вызывает триггер DELETE) отвергаются
// триггерами. Внешних ключей нет, как и у соседних таблиц.
// `version` — ПОРЯДКОВЫЙ номер выпуска: следующий после 9 (миграция 0012). Регистрацию в migrations.lock делает интегратор.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const EXECUTOR_IDENTITY_VERSION = 10;

const nonEmpty = (column: string): string => `${column} TEXT NOT NULL CHECK (length(${column}) > 0)`;
const refuse = (name: string, event: string, when: string): string =>
  `CREATE TRIGGER executor_identity_${name} BEFORE ${event} ON executor_identity ${when}BEGIN SELECT RAISE(ABORT, 'executor identity is append-only'); END`;

export const EXECUTOR_IDENTITY_MIGRATION: MigrationDef = {
  logical: "0341",
  version: EXECUTOR_IDENTITY_VERSION,
  group: "additive",
  statements: [
    `CREATE TABLE executor_identity (actor_id TEXT NOT NULL PRIMARY KEY CHECK (length(actor_id) > 0), ${nonEmpty("key_kind")}, ${nonEmpty("subject_key")} UNIQUE, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, ${nonEmpty("created_by")})`,
    refuse("no_update", "UPDATE", ""),
    refuse("no_delete", "DELETE", ""),
    refuse("no_replace", "INSERT", "WHEN EXISTS (SELECT 1 FROM executor_identity WHERE actor_id = NEW.actor_id OR subject_key = NEW.subject_key) "),
    schemaVersionStatement(EXECUTOR_IDENTITY_VERSION),
  ],
};
