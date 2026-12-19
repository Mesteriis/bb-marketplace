// Миграция 0101 (P31-01): открытые ключи собственного узла (data-schema.md §7, T257 F-5). Приватного материала здесь нет:
// он лежит файлом 0600 в каталоге плагина (ADR-0008 §2, Q-04/D6).
// `version` — ПОРЯДКОВЫЙ номер выпуска (ADR-0002 §3, T257 F-4), а не логический номер файла. Сейчас выпущена одна миграция
// (0001, version=1), поэтому здесь 2; при регистрации интегратор ставит «текущий максимум + 1» и записывает его в замок.
// Индекс `index.ts` (владелец P3A-04) эта миграция не регистрирует.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const NODE_KEYS_VERSION = 2;

export const NODE_KEYS_MIGRATION: MigrationDef = {
  logical: "0101",
  version: NODE_KEYS_VERSION,
  group: "additive",
  statements: [
    `CREATE TABLE node_key (fingerprint TEXT NOT NULL PRIMARY KEY CHECK (length(fingerprint) = 64 AND fingerprint NOT GLOB '*[^0-9a-f]*'), node_id TEXT NOT NULL CHECK (length(node_id) > 0), public_key TEXT NOT NULL CHECK (length(public_key) = 64 AND public_key NOT GLOB '*[^0-9a-f]*'), state TEXT NOT NULL CHECK (state IN ('active','retired')), created_at INTEGER NOT NULL, retired_at INTEGER NULL, created_by TEXT NOT NULL)`,
    `CREATE UNIQUE INDEX node_key_active ON node_key (node_id) WHERE state = 'active'`,
    schemaVersionStatement(NODE_KEYS_VERSION),
  ],
};
