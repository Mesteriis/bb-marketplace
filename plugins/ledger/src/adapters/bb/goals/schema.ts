// Tables of the savings goals: every change of a goal is a version (the latest is in force), and a journal. Everything
// else (saved, contribution, state) is counted again from the balances and the budget.
import { goalBody } from "../../../core/goals/model.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const goalsTable = "ledger_goals";
export const goalsJournalTable = "ledger_goals_journal";
export const goalTables = [goalsTable, goalsJournalTable] as const;

export const goalTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${goalsTable} (
    id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version > 0), body TEXT NOT NULL CHECK(json_valid(body)),
    author TEXT NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY (id, version)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${goalsJournalTable} (
    sequence INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL,
    detail TEXT NOT NULL CHECK(json_valid(detail))
  ) STRICT;`;

/** Backup check: every version reads as a goal. */
export function verifyGoalRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, body FROM main.${goalsTable}`).all()) {
    requireIntegrity(typeof row.id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(row.id) && goalBody.safeParse(parseJson(row.body)).success);
  }
  for (const row of db.prepare(`SELECT detail FROM main.${goalsJournalTable}`).all()) parseJson(row.detail);
}
