// Миграция 0402 (P7-01b; диапазон 0400–0449, README §2.4): пункты пакета контекста. CHECK вида у таблицы пунктов из 0001
// расширить без пересоздания нельзя (README §2.4а), поэтому создаётся новая таблица; прежние не меняются — группа `additive`.
// Перечни значений записаны литералами (не берутся из context): текст оператора заморожен.
// `version` — ПОРЯДКОВЫЙ номер выпуска: текущий максимум (5) + 1. Регистрацию в индексе и migrations.lock делает интегратор.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const CONTEXT_BUNDLE_STORE_VERSION = 6;

export const CONTEXT_BUNDLE_STORE_MIGRATION: MigrationDef = {
  logical: "0402",
  version: CONTEXT_BUNDLE_STORE_VERSION,
  group: "additive",
  statements: [
    `CREATE TABLE context_bundle_entry (id TEXT PRIMARY KEY NOT NULL, bundle_id TEXT NOT NULL, source_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('brief','requirement','contract','decision','artifact','file','doc','summary')), category TEXT NOT NULL CHECK (category IN ('rules','knowledge','profile','task')), source_uri TEXT NOT NULL, version TEXT, "commit" TEXT, hash TEXT, revision INTEGER CHECK (revision IS NULL OR (typeof(revision) = 'integer' AND revision >= 1)), scope TEXT NOT NULL, author TEXT NOT NULL, access TEXT NOT NULL, size_bytes INTEGER NOT NULL CHECK (typeof(size_bytes) = 'integer' AND size_bytes >= 0), knowledge_status TEXT CHECK (knowledge_status IS NULL OR knowledge_status IN ('proposed','verified','stale','revoked')), summarizes TEXT, included TEXT NOT NULL CHECK (included IN ('inline','by_ref')), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL, UNIQUE (bundle_id, source_id), CHECK ((kind = 'summary') = (summarizes IS NOT NULL)))`,
    schemaVersionStatement(CONTEXT_BUNDLE_STORE_VERSION),
  ],
};
