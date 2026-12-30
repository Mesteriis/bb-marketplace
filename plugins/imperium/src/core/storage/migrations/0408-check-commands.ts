// Миграция 0408 (К4, T1575; диапазон 0400–0449, README §2.4): команда проверки версии критерия и то, чем кончился её запуск.
// Отдельными таблицами: у `criterion_check` перечень видов зашит в ограничении, а выпущенные таблицы не меняются. Строки
// только добавляются.
// `version` — ПОРЯДКОВЫЙ номер выпуска: следующий после 14 (миграция 0342). Строку migrations.lock вносит эта карточка.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const CHECK_COMMANDS_VERSION = 15;

const AUDIT = "created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL";

/** Три триггера таблицы; `same` — условие совпадения ключа: `INSERT OR REPLACE` не вызывает триггер DELETE. */
const appendOnly = (table: string, same: string): string[] => {
  const refuse = (name: string, event: string, when: string): string =>
    `CREATE TRIGGER ${table}_${name} BEFORE ${event} ON ${table} ${when}BEGIN SELECT RAISE(ABORT, '${table} is append-only'); END`;
  return [refuse("no_update", "UPDATE", ""), refuse("no_delete", "DELETE", ""), refuse("no_replace", "INSERT", `WHEN EXISTS (SELECT 1 FROM ${table} WHERE ${same}) `)];
};

export const CHECK_COMMANDS_MIGRATION: MigrationDef = {
  logical: "0408",
  version: CHECK_COMMANDS_VERSION,
  group: "additive",
  statements: [
    `CREATE TABLE criterion_command (criterion_id TEXT NOT NULL, criterion_version INTEGER NOT NULL, command TEXT NOT NULL, ${AUDIT}, PRIMARY KEY (criterion_id, criterion_version))`,
    `CREATE TABLE check_command_output (run_id TEXT NOT NULL, criterion_id TEXT NOT NULL, command TEXT NOT NULL, exit_code INTEGER, timed_out INTEGER NOT NULL CHECK (timed_out IN (0, 1)), tail TEXT NOT NULL, duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0), ${AUDIT}, PRIMARY KEY (run_id, criterion_id))`,
    ...appendOnly("criterion_command", "criterion_id = NEW.criterion_id AND criterion_version = NEW.criterion_version"),
    ...appendOnly("check_command_output", "run_id = NEW.run_id AND criterion_id = NEW.criterion_id"),
    schemaVersionStatement(CHECK_COMMANDS_VERSION),
  ],
};
