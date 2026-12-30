// Миграция 0012 (P3A-05c; диапазон P3A, README §2.4): номер формата хэша события журнала. Прежние строки получают 1.
// Журнал только дополняется: таблица не пересоздаётся, колонка добавляется ADD COLUMN и потому стоит после колонок
// аудита (единственное такое исключение — см. schema-columns.test.ts). Перечня значений в схеме нет: новый формат не должен
// требовать пересоздания (README §2.4а); неизвестный номер отвергает проверка цепочки (hash-chain.ts).
// `version` — ПОРЯДКОВЫЙ номер выпуска: следующий после 8 (миграция 0011, P3D-05c). Регистрацию в migrations.lock делает интегратор.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const EVENT_HASH_FORMAT_VERSION = 9;

export const EVENT_HASH_FORMAT_MIGRATION: MigrationDef = {
  logical: "0012",
  version: EVENT_HASH_FORMAT_VERSION,
  group: "additive",
  statements: [
    "ALTER TABLE event ADD COLUMN hash_format INTEGER NOT NULL DEFAULT 1",
    schemaVersionStatement(EVENT_HASH_FORMAT_VERSION),
  ],
};
