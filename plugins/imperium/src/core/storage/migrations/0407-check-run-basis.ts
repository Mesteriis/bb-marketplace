// Миграция 0407 (P7-06; диапазон 0400–0449, README §2.4): на какой запуск проверки опирается подтверждение `review.verify`
// либо запись приёмки. Строка пишется в той же транзакции, что запись, на которую ссылается; правка, удаление и замещение
// отвергаются триггерами. Выпущенные таблицы не меняются.
// `version` — ПОРЯДКОВЫЙ номер выпуска: следующий после 12 (миграция 0325). Строку migrations.lock вносит эта карточка.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const CHECK_RUN_BASIS_VERSION = 13;

const refuse = (name: string, event: string, when = ""): string =>
  `CREATE TRIGGER check_run_basis_${name} BEFORE ${event} ON check_run_basis ${when}BEGIN SELECT RAISE(ABORT, 'check_run_basis is append-only'); END`;

export const CHECK_RUN_BASIS_MIGRATION: MigrationDef = {
  logical: "0407",
  version: CHECK_RUN_BASIS_VERSION,
  group: "additive",
  statements: [
    "CREATE TABLE check_run_basis (subject_kind TEXT NOT NULL CHECK (subject_kind IN ('review','acceptance')), subject_id TEXT NOT NULL, run_id TEXT NOT NULL, run_no INTEGER NOT NULL CHECK (run_no >= 1), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL, PRIMARY KEY (subject_kind, subject_id))",
    refuse("no_update", "UPDATE"),
    refuse("no_delete", "DELETE"),
    // `INSERT OR REPLACE` не вызывает триггер DELETE.
    refuse("no_replace", "INSERT", "WHEN EXISTS (SELECT 1 FROM check_run_basis WHERE subject_kind = NEW.subject_kind AND subject_id = NEW.subject_id) "),
    schemaVersionStatement(CHECK_RUN_BASIS_VERSION),
  ],
};
