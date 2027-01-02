import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const PROJECT_PASSPORT_MIGRATION: MigrationDef = {
  logical: "0415",
  version: 25,
  group: "additive",
  statements: [
    `CREATE TABLE project_passport (
      project_id TEXT NOT NULL PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
      check_json TEXT CHECK (check_json IS NULL OR (json_valid(check_json) AND json_type(check_json)='object')),
      run_json TEXT CHECK (run_json IS NULL OR (json_valid(run_json) AND json_type(run_json)='object')),
      check_off INTEGER NOT NULL DEFAULT 0 CHECK (check_off IN (0,1)),
      updated_at INTEGER NOT NULL,
      updated_by TEXT NOT NULL
    )`,
    schemaVersionStatement(25),
  ],
};
