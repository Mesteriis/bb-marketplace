import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const PROJECT_MAP_MIGRATION: MigrationDef = {
  logical: "0411",
  version: 21,
  group: "additive",
  statements: [
    `CREATE TABLE project_map (
      project_id TEXT NOT NULL PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
      source_run_id TEXT NOT NULL,
      binding_id TEXT,
      source_key TEXT CHECK (source_key IS NULL OR (length(source_key) = 64 AND source_key NOT GLOB '*[^0-9a-f]*')),
      commit_sha TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      map_json TEXT NOT NULL CHECK (json_valid(map_json)),
      stale_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(stale_json)),
      incomplete INTEGER NOT NULL DEFAULT 0 CHECK (incomplete IN (0,1))
    )`,
    schemaVersionStatement(21),
  ],
};
