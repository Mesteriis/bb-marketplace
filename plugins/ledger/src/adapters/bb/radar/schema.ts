// Tables of «Фискальный радар». Findings, proposals with verdicts, runs, the journal and the settings (schedule, models,
// urgency, the BB project of the agents' threads, the owner's domains) go into backups: a restored profile keeps them.
import { radarRun, radarSettings } from "../../../core/radar/contract.ts";
import { finding, proposal } from "../../../core/radar/model.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const radarFindingsTable = "ledger_radar_findings";
export const radarProposalsTable = "ledger_radar_proposals";
export const radarRunsTable = "ledger_radar_runs";
export const radarJournalTable = "ledger_radar_journal";
export const radarSettingsTable = "ledger_radar_settings";
/** The tables a backup carries. */
export const radarTables = [radarFindingsTable, radarProposalsTable, radarRunsTable, radarJournalTable, radarSettingsTable] as const;

export const radarTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${radarFindingsTable} (
    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${radarProposalsTable} (
    id TEXT PRIMARY KEY NOT NULL, run_id TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${radarRunsTable} (
    id TEXT PRIMARY KEY NOT NULL, started_at TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${radarJournalTable} (
    sequence INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL,
    detail TEXT NOT NULL CHECK(json_valid(detail))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${radarSettingsTable} (
    id INTEGER PRIMARY KEY CHECK(id = 1), body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;`;

/** Backup check: every row reads as what it is and carries its own key. */
export function verifyRadarRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, body FROM main.${radarFindingsTable}`).all()) {
    requireIntegrity(finding.safeParse(parseJson(row.body)).data?.id === row.id);
  }
  for (const row of db.prepare(`SELECT id, run_id, body FROM main.${radarProposalsTable}`).all()) {
    const parsed = proposal.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed?.id === row.id && parsed?.runId === row.run_id);
  }
  for (const row of db.prepare(`SELECT id, body FROM main.${radarRunsTable}`).all()) {
    requireIntegrity(radarRun.safeParse(parseJson(row.body)).data?.id === row.id);
  }
  for (const row of db.prepare(`SELECT detail FROM main.${radarJournalTable}`).all()) parseJson(row.detail);
  for (const row of db.prepare(`SELECT id, body FROM main.${radarSettingsTable}`).all()) {
    requireIntegrity(row.id === 1 && radarSettings.safeParse(parseJson(row.body)).success);
  }
}
