// Tables of the quick actions on a contract (packages of documents). All of them go into backups: copies made before them
// restore without them. The journal holds actions and identifiers only — no contract text and no personal value.
import { packageRun, packageVerdict, storedPackage } from "../../../core/contract-review/package-run.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const actionRunsTable = "ledger_contract_action_runs";
export const actionPackagesTable = "ledger_contract_action_packages";
export const actionVerdictsTable = "ledger_contract_action_verdicts";
export const actionJournalTable = "ledger_contract_action_journal";
export const contractActionTables = [actionRunsTable, actionPackagesTable, actionVerdictsTable, actionJournalTable] as const;

export const contractActionTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${actionRunsTable} (
    id TEXT PRIMARY KEY NOT NULL, contract_id TEXT NOT NULL, key TEXT NOT NULL, queued_at TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS ${actionRunsTable}_contract ON ${actionRunsTable} (contract_id, queued_at);
  CREATE INDEX IF NOT EXISTS ${actionRunsTable}_key ON ${actionRunsTable} (key);
  CREATE TABLE IF NOT EXISTS ${actionPackagesTable} (
    id TEXT PRIMARY KEY NOT NULL, run_id TEXT NOT NULL, contract_id TEXT NOT NULL, kind TEXT NOT NULL, version INTEGER NOT NULL,
    created_at TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), UNIQUE (contract_id, kind, version)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${actionVerdictsTable} (
    package_id TEXT NOT NULL, item_id TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), PRIMARY KEY (package_id, item_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${actionJournalTable} (
    sequence INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL CHECK(json_valid(detail))
  ) STRICT;`;

/** Backup check: every row reads as what it is and carries its own key. */
export function verifyContractActionRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, contract_id, key, body FROM main.${actionRunsTable}`).all()) {
    const run = packageRun.safeParse(parseJson(row.body)).data;
    requireIntegrity(run?.id === row.id && run?.contractId === row.contract_id && run?.key === row.key);
  }
  for (const row of db.prepare(`SELECT id, run_id, contract_id, kind, version, body FROM main.${actionPackagesTable}`).all()) {
    const value = storedPackage.safeParse(parseJson(row.body)).data;
    requireIntegrity(value?.id === row.id && value?.runId === row.run_id && value?.contractId === row.contract_id && value?.kind === row.kind
      && value?.version === row.version);
  }
  for (const row of db.prepare(`SELECT item_id, body FROM main.${actionVerdictsTable}`).all()) {
    requireIntegrity(packageVerdict.safeParse(parseJson(row.body)).data?.itemId === row.item_id);
  }
  for (const row of db.prepare(`SELECT detail FROM main.${actionJournalTable}`).all()) parseJson(row.detail);
}
