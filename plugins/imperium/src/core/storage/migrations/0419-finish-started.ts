import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const FINISH_STARTED_MIGRATION: MigrationDef = {
  logical: "0419",
  version: 29,
  group: "additive",
  statements: [
    "ALTER TABLE pipeline_run ADD COLUMN finish_started INTEGER NOT NULL DEFAULT 0 CHECK (finish_started IN (0, 1))",
    "ALTER TABLE pipeline_card ADD COLUMN continues_started INTEGER NOT NULL DEFAULT 0 CHECK (continues_started IN (0, 1))",
    schemaVersionStatement(29),
  ],
};
