// Миграция 0010 (P3A-09): результат безопасного зонда и приёма событий, одна строка на (узел, поверхность) (data-schema.md §7, T229).
// `version` — ПОРЯДКОВЫЙ номер выпуска (ADR-0002 §3, T257 F-4), а не логический номер файла: выпущены 0001 (1) и 0101 (2), поэтому здесь 3.
// ВЫПУЩЕННЫЙ ОПЕРАТОР НЕ ПРАВИТСЯ. Один SQL-оператор на элемент массива.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const ADAPTER_CAPABILITY_VERSION = 3;

export const ADAPTER_CAPABILITY_MIGRATION: MigrationDef = {
  logical: "0010",
  version: ADAPTER_CAPABILITY_VERSION,
  group: "additive",
  statements: [
    `CREATE TABLE adapter_capability (node_id TEXT NOT NULL CHECK (length(node_id) > 0), surface TEXT NOT NULL CHECK (length(surface) > 0), available INTEGER NULL CHECK (available IN (0,1)), detail TEXT NOT NULL CHECK (detail IN ('found','found_partial','absent','accepted','host_rejected','probe_failed','not_probed','client_reported')), probed_at INTEGER NOT NULL, sdk_version TEXT NULL, PRIMARY KEY (node_id, surface))`,
    schemaVersionStatement(ADAPTER_CAPABILITY_VERSION),
  ],
};
