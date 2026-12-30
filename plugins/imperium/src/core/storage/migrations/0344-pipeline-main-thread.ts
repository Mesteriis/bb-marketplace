// Миграция 0344: главный тред заявки и промт владельца. Все треды заявки — подтреды главного; `main_thread` пуст, пока
// тред не заведён, и очищается, когда его удалили или убрали в архив. `prompt` — слова владельца при «Отдать в работу».
// `version` — ПОРЯДКОВЫЙ номер выпуска: следующий после 17 (миграция 0343). Строку migrations.lock вносит эта карточка.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const PIPELINE_MAIN_THREAD_VERSION = 18;

export const PIPELINE_MAIN_THREAD_MIGRATION: MigrationDef = {
  logical: "0344",
  version: PIPELINE_MAIN_THREAD_VERSION,
  group: "additive",
  statements: [
    "ALTER TABLE pipeline_run ADD COLUMN main_thread TEXT",
    "ALTER TABLE pipeline_run ADD COLUMN prompt TEXT",
    schemaVersionStatement(PIPELINE_MAIN_THREAD_VERSION),
  ],
};
