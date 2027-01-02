import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const CHECK_DIGEST_MIGRATION: MigrationDef = {
  logical: "0414",
  version: 24,
  group: "additive",
  statements: [
    "ALTER TABLE check_command_output ADD COLUMN digest_json TEXT",
    schemaVersionStatement(24),
  ],
};
