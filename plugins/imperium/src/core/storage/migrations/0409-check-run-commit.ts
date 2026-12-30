// Миграция 0409 (К4, T1575; диапазон 0400–0449, README §2.4): коммит, на котором шли команды проверки. Пуст у запуска
// отдельной задачи и у запуска без подходящей копии. Выпущенные строки не трогаются: столбец добавляется.
// `version` — ПОРЯДКОВЫЙ номер выпуска: следующий после 15 (миграция 0408). Строку migrations.lock вносит эта карточка.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const CHECK_RUN_COMMIT_VERSION = 16;

export const CHECK_RUN_COMMIT_MIGRATION: MigrationDef = {
  logical: "0409",
  version: CHECK_RUN_COMMIT_VERSION,
  group: "additive",
  statements: ["ALTER TABLE check_run ADD COLUMN commit_sha TEXT", schemaVersionStatement(CHECK_RUN_COMMIT_VERSION)],
};
