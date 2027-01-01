import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const PROJECT_SCHEME_MIGRATION: MigrationDef = {
  logical: "0413",
  version: 23,
  group: "additive",
  statements: [
    `CREATE TABLE project_scheme (
      project_id TEXT NOT NULL PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
      scheme_json TEXT NOT NULL CHECK (json_valid(scheme_json) AND json_type(scheme_json)='object'),
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE project_scheme_proposal (
      campaign_id TEXT NOT NULL PRIMARY KEY REFERENCES pipeline_run(campaign_id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      base_json TEXT NOT NULL CHECK (json_valid(base_json) AND json_type(base_json)='object'),
      scheme_json TEXT NOT NULL CHECK (json_valid(scheme_json) AND json_type(scheme_json)='object'),
      updated_at INTEGER NOT NULL
    )`,
    schemaVersionStatement(23),
  ],
};
