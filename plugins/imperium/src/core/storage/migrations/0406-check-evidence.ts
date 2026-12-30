// Миграция 0406 (P7-14; диапазон 0400–0449, README §2.4): ожидание версии критерия, запуск проверки и его итоги по критериям.
// Строки только добавляются: правка, удаление и замещение отвергаются триггерами. Выпущенные таблицы не меняются.
// `version` — ПОРЯДКОВЫЙ номер выпуска: следующий после 10 (миграция 0341, D925). Строки migrations.lock делает интегратор.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const CHECK_EVIDENCE_VERSION = 11;

const AUDIT = "created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL";

/** Три триггера таблицы; `same` — условие совпадения ключа: `INSERT OR REPLACE` не вызывает триггер DELETE. */
const appendOnly = (table: string, same: string): string[] => {
  const refuse = (name: string, event: string, when: string): string =>
    `CREATE TRIGGER ${table}_${name} BEFORE ${event} ON ${table} ${when}BEGIN SELECT RAISE(ABORT, '${table} is append-only'); END`;
  return [refuse("no_update", "UPDATE", ""), refuse("no_delete", "DELETE", ""), refuse("no_replace", "INSERT", `WHEN EXISTS (SELECT 1 FROM ${table} WHERE ${same}) `)];
};

export const CHECK_EVIDENCE_MIGRATION: MigrationDef = {
  logical: "0406",
  version: CHECK_EVIDENCE_VERSION,
  group: "additive",
  statements: [
    `CREATE TABLE criterion_check (criterion_id TEXT NOT NULL, criterion_version INTEGER NOT NULL, path TEXT NOT NULL, expect_kind TEXT NOT NULL CHECK (expect_kind IN ('exists','sha256','contains')), expect_value TEXT, ${AUDIT}, PRIMARY KEY (criterion_id, criterion_version), CHECK ((expect_kind = 'exists') = (expect_value IS NULL)))`,
    `CREATE TABLE check_run (run_id TEXT NOT NULL PRIMARY KEY, task_id TEXT NOT NULL, attempt_id TEXT NOT NULL, run_no INTEGER NOT NULL CHECK (run_no >= 1), command_id TEXT NOT NULL, candidate TEXT, simulated INTEGER NOT NULL CHECK (simulated IN (0, 1)), complete INTEGER NOT NULL CHECK (complete IN (0, 1)), version_sources_json TEXT NOT NULL, ${AUDIT}, UNIQUE (task_id, run_no), CHECK ((complete = 1) = (candidate IS NOT NULL)))`,
    `CREATE TABLE check_result (run_id TEXT NOT NULL, criterion_id TEXT NOT NULL, criterion_version INTEGER NOT NULL, criterion_text TEXT NOT NULL, result TEXT NOT NULL CHECK (result IN ('pass','fail','blocked','inconclusive')), reason TEXT, evidence_id TEXT, size_bytes INTEGER, sha256 TEXT, ${AUDIT}, PRIMARY KEY (run_id, criterion_id))`,
    ...appendOnly("criterion_check", "criterion_id = NEW.criterion_id AND criterion_version = NEW.criterion_version"),
    ...appendOnly("check_run", "run_id = NEW.run_id OR (task_id = NEW.task_id AND run_no = NEW.run_no)"),
    ...appendOnly("check_result", "run_id = NEW.run_id AND criterion_id = NEW.criterion_id"),
    schemaVersionStatement(CHECK_EVIDENCE_VERSION),
  ],
};
