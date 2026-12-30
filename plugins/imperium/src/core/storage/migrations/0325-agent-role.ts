// Миграция 0325 (P6A-10b, диапазон P6A, README §2.4): роли владельца и источник сборки ревизии профиля. Только новые таблицы:
// прежние профили, их ревизии, хэши, указатели и триггеры не меняются; в тело ревизии полей не добавляется.
// `version` — ПОРЯДКОВЫЙ номер выпуска: следующий после 11 (миграция 0406). Замок и `released-migrations` дописывает интегратор.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const AGENT_ROLE_VERSION = 12;

const AUDIT = "created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL";

export const AGENT_ROLE_MIGRATION: MigrationDef = {
  logical: "0325",
  version: AGENT_ROLE_VERSION,
  group: "additive",
  statements: [
    `CREATE TABLE agent_role (id TEXT NOT NULL PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, department TEXT NOT NULL, permissions_json TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, ${AUDIT})`,
    `CREATE TABLE agent_profile_revision_source (revision_id TEXT NOT NULL PRIMARY KEY, role_id TEXT NOT NULL, tools_json TEXT NOT NULL, host_id TEXT NOT NULL, provider_id TEXT NOT NULL, model_id TEXT NOT NULL, ${AUDIT})`,
    schemaVersionStatement(AGENT_ROLE_VERSION),
  ],
};
