import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const REVIEW_FINDINGS_MIGRATION: MigrationDef = {
  logical: "0416",
  version: 26,
  group: "additive",
  statements: [
    `CREATE TABLE review_finding (
      task_id TEXT NOT NULL REFERENCES pipeline_card(task_id),
      no INTEGER NOT NULL CHECK (no > 0),
      round INTEGER NOT NULL CHECK (round > 0),
      step INTEGER NOT NULL CHECK (step >= 0),
      place TEXT NOT NULL,
      problem TEXT NOT NULL,
      need TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('open','fixed','withdrawn')),
      note TEXT,
      answered_by TEXT REFERENCES pipeline_card(task_id),
      PRIMARY KEY (task_id, no)
    )`,
    "ALTER TABLE pipeline_card ADD COLUMN review_response_hash TEXT",
    "ALTER TABLE pipeline_card ADD COLUMN reviewed_head TEXT",
    "ALTER TABLE pipeline_run ADD COLUMN outside_count INTEGER NOT NULL DEFAULT 0 CHECK (outside_count BETWEEN 0 AND 20)",
    "ALTER TABLE pipeline_run ADD COLUMN outside_omitted INTEGER NOT NULL DEFAULT 0 CHECK (outside_omitted >= 0)",
    schemaVersionStatement(26),
  ],
};
