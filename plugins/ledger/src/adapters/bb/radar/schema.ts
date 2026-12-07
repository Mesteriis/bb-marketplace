// Tables of «Фискальный радар». Findings, proposals with verdicts, runs, the journal and the settings (schedule, models,
// urgency, the BB project of the agents' threads, the owner's domains), and since R2 the opportunities with their
// proposals and the owner's questionnaire go into backups: a restored profile keeps them.
import { defaultRadarSettings, radarRun, radarSettings } from "../../../core/radar/contract.ts";
import { finding, proposal } from "../../../core/radar/model.ts";
import { opportunity, opportunityProposal } from "../../../core/radar/opportunity.ts";
import { readQuestionnaire } from "../../../core/radar/questionnaire.ts";
import { keptOwnerDomains } from "../../../core/radar/sources.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const radarFindingsTable = "ledger_radar_findings";
export const radarProposalsTable = "ledger_radar_proposals";
export const radarRunsTable = "ledger_radar_runs";
export const radarJournalTable = "ledger_radar_journal";
export const radarSettingsTable = "ledger_radar_settings";
/** R2: the owner's opportunities, the proposals of the opportunity runs, the owner's questionnaire. */
export const radarOpportunitiesTable = "ledger_radar_opportunities";
export const radarOpportunityProposalsTable = "ledger_radar_opportunity_proposals";
export const radarQuestionnaireTable = "ledger_radar_questionnaire";
/** The tables of R1 (copies of ec626479 carry these only) and of R2. */
export const radarWatchTables = [radarFindingsTable, radarProposalsTable, radarRunsTable, radarJournalTable, radarSettingsTable] as const;
export const radarOpportunityTables = [radarOpportunitiesTable, radarOpportunityProposalsTable, radarQuestionnaireTable] as const;
/** The tables a backup carries. */
export const radarTables = [...radarWatchTables, ...radarOpportunityTables] as const;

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
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${radarOpportunitiesTable} (
    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${radarOpportunityProposalsTable} (
    id TEXT PRIMARY KEY NOT NULL, run_id TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${radarQuestionnaireTable} (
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
    // A copy made while the threads opened in a chosen project carries `projectId`: dropped on reading, as by the store.
    const parsed = parseJson(row.body);
    const object = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
    const { projectId: _projectId, ...body } = object ? parsed as Record<string, unknown> : {};
    // Domains a stricter check no longer takes are dropped on reading, not a broken copy (R3).
    const domains = Array.isArray(body.domains) ? { domains: keptOwnerDomains(body.domains) } : {};
    requireIntegrity(row.id === 1 && object && radarSettings.safeParse({ ...defaultRadarSettings, ...body, ...domains }).success);
  }
  for (const row of db.prepare(`SELECT id, body FROM main.${radarOpportunitiesTable}`).all()) {
    requireIntegrity(opportunity.safeParse(parseJson(row.body)).data?.id === row.id);
  }
  for (const row of db.prepare(`SELECT id, run_id, body FROM main.${radarOpportunityProposalsTable}`).all()) {
    const parsed = opportunityProposal.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed?.id === row.id && parsed?.runId === row.run_id);
  }
  for (const row of db.prepare(`SELECT id, body FROM main.${radarQuestionnaireTable}`).all()) {
    requireIntegrity(row.id === 1 && readQuestionnaire(parseJson(row.body)) !== null);
  }
}
