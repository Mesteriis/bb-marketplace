// Tables of «Юридическая оценка договора». All of them go into backups: copies made before them restore without them.
// The journal holds actions and identifiers only (run, contract, status, counts) — no contract text and no personal value.
import {
  reviewProfile, reviewRun, storedAssessment, storedReviewSettings, storedDecision, storedVerdict,
} from "../../../core/contract-review/contract.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const reviewSettingsTable = "ledger_contract_review_settings";
export const reviewProfilesTable = "ledger_contract_review_profiles";
export const reviewTextsTable = "ledger_contract_review_texts";
export const reviewRunsTable = "ledger_contract_review_runs";
export const reviewAssessmentsTable = "ledger_contract_review_assessments";
export const reviewVerdictsTable = "ledger_contract_review_verdicts";
export const reviewDecisionsTable = "ledger_contract_review_decisions";
export const reviewJournalTable = "ledger_contract_review_journal";
export const contractReviewTables = [reviewSettingsTable, reviewProfilesTable, reviewTextsTable, reviewRunsTable, reviewAssessmentsTable,
  reviewVerdictsTable, reviewDecisionsTable, reviewJournalTable] as const;

export const contractReviewTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${reviewSettingsTable} (
    id INTEGER PRIMARY KEY CHECK(id = 1), body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${reviewProfilesTable} (
    contract_id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${reviewTextsTable} (
    sha256 TEXT PRIMARY KEY NOT NULL, masked TEXT NOT NULL, labels TEXT NOT NULL CHECK(json_valid(labels)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${reviewRunsTable} (
    id TEXT PRIMARY KEY NOT NULL, contract_id TEXT NOT NULL, sha256 TEXT NOT NULL, queued_at TEXT NOT NULL,
    body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS ${reviewRunsTable}_contract ON ${reviewRunsTable} (contract_id, queued_at);
  CREATE TABLE IF NOT EXISTS ${reviewAssessmentsTable} (
    id TEXT PRIMARY KEY NOT NULL, contract_id TEXT NOT NULL, version INTEGER NOT NULL, created_at TEXT NOT NULL, seen_at TEXT,
    body TEXT NOT NULL CHECK(json_valid(body)), UNIQUE (contract_id, version)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${reviewVerdictsTable} (
    assessment_id TEXT NOT NULL, item_id TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), PRIMARY KEY (assessment_id, item_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${reviewDecisionsTable} (
    assessment_id TEXT NOT NULL, item_id TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), PRIMARY KEY (assessment_id, item_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${reviewJournalTable} (
    sequence INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL CHECK(json_valid(detail))
  ) STRICT;`;

/** Backup check: every row reads as what it is and carries its own key. */
export function verifyContractReviewRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, body FROM main.${reviewSettingsTable}`).all()) {
    requireIntegrity(row.id === 1 && storedReviewSettings.safeParse(parseJson(row.body)).success);
  }
  for (const row of db.prepare(`SELECT body FROM main.${reviewProfilesTable}`).all()) requireIntegrity(reviewProfile.safeParse(parseJson(row.body)).success);
  for (const row of db.prepare(`SELECT labels FROM main.${reviewTextsTable}`).all()) {
    const labels = parseJson(row.labels);
    requireIntegrity(labels !== null && typeof labels === "object" && Object.values(labels).every(value => typeof value === "string"));
  }
  for (const row of db.prepare(`SELECT id, contract_id, sha256, body FROM main.${reviewRunsTable}`).all()) {
    const run = reviewRun.safeParse(parseJson(row.body)).data;
    requireIntegrity(run?.id === row.id && run?.contractId === row.contract_id && run?.sha256 === row.sha256);
  }
  for (const row of db.prepare(`SELECT id, contract_id, version, body FROM main.${reviewAssessmentsTable}`).all()) {
    const value = storedAssessment.safeParse(parseJson(row.body)).data;
    requireIntegrity(value?.id === row.id && value?.contractId === row.contract_id && value?.version === row.version);
  }
  for (const row of db.prepare(`SELECT item_id, body FROM main.${reviewVerdictsTable}`).all()) {
    requireIntegrity(storedVerdict.safeParse(parseJson(row.body)).data?.itemId === row.item_id);
  }
  for (const row of db.prepare(`SELECT item_id, body FROM main.${reviewDecisionsTable}`).all()) {
    requireIntegrity(storedDecision.safeParse(parseJson(row.body)).data?.itemId === row.item_id);
  }
  for (const row of db.prepare(`SELECT detail FROM main.${reviewJournalTable}`).all()) parseJson(row.detail);
}
