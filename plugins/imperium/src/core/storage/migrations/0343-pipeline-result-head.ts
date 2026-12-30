// Миграция 0343 (К1, T1575, долг ревью T1589): вершина ветки заявки, показанная владельцу при `result_ready`, и отметка
// начатого слияния (`merging_head`): пока она стоит, исход слияния неизвестен и сверяется по репозиторию. Выпущенные
// строки 0342 не трогаются: столбцы добавляются.
// `version` — ПОРЯДКОВЫЙ номер выпуска: следующий после 16 (миграция 0409). Строку migrations.lock вносит эта карточка.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const PIPELINE_RESULT_HEAD_VERSION = 17;

export const PIPELINE_RESULT_HEAD_MIGRATION: MigrationDef = {
  logical: "0343",
  version: PIPELINE_RESULT_HEAD_VERSION,
  group: "additive",
  statements: [
    "ALTER TABLE pipeline_run ADD COLUMN result_head TEXT",
    "ALTER TABLE pipeline_run ADD COLUMN merging_head TEXT",
    schemaVersionStatement(PIPELINE_RESULT_HEAD_VERSION),
  ],
};
