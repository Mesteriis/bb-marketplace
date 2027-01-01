import { schemaVersionStatement, type MigrationDef } from "../migrate.ts";

export const LIVE_MIGRATION: MigrationDef = {
  logical: "0417",
  version: 27,
  group: "additive",
  statements: [
    `CREATE TABLE live_run (
      attempt_id TEXT NOT NULL PRIMARY KEY REFERENCES execution_attempt(id) ON DELETE CASCADE,
      campaign_id TEXT NOT NULL REFERENCES pipeline_run(campaign_id) ON DELETE CASCADE,
      head TEXT NOT NULL,
      basis TEXT NOT NULL,
      round INTEGER NOT NULL CHECK (round > 0),
      requirements_json TEXT NOT NULL,
      ready INTEGER NOT NULL DEFAULT 0 CHECK (ready IN (0,1)),
      report_json TEXT,
      response_hash TEXT
    )`,
    "CREATE INDEX live_run_campaign ON live_run(campaign_id)",
    `CREATE TABLE live_shot (
      id TEXT NOT NULL PRIMARY KEY,
      attempt_id TEXT NOT NULL REFERENCES live_run(attempt_id) ON DELETE CASCADE,
      sha256 TEXT NOT NULL,
      png TEXT NOT NULL,
      bytes INTEGER NOT NULL CHECK (bytes BETWEEN 1 AND 524288)
    )`,
    "CREATE INDEX live_shot_attempt ON live_shot(attempt_id)",
    schemaVersionStatement(27),
  ],
};
