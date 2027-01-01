import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const PROJECT_RULES_MIGRATION: MigrationDef = {
  logical: "0418",
  version: 28,
  group: "additive",
  statements: [
    `CREATE TABLE project_rule (
      project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('active','dismissed')),
      text TEXT,
      command TEXT,
      rev INTEGER NOT NULL CHECK (rev > 0),
      PRIMARY KEY (project_id,id),
      CHECK ((state='active' AND text IS NOT NULL) OR (state='dismissed' AND text IS NULL AND command IS NULL))
    )`,
    "ALTER TABLE pipeline_run ADD COLUMN rules_json TEXT",
    "ALTER TABLE pipeline_card ADD COLUMN rule_refs TEXT",
    "ALTER TABLE review_finding ADD COLUMN rule_hint TEXT",
    schemaVersionStatement(28),
  ],
};
