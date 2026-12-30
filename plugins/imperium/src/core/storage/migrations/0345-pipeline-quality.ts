// К-Q3 (T1575): отчёт ворот качества хранится вместе с исходом проверки и её вершиной.
import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const PIPELINE_QUALITY_MIGRATION: MigrationDef = {
  logical: "0345",
  version: 19,
  group: "additive",
  statements: [
    "ALTER TABLE pipeline_check ADD COLUMN report_json TEXT",
    schemaVersionStatement(19),
  ],
};
