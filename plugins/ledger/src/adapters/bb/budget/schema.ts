// Tables of the family budget: only the owner's word — limits as versions in time and the «обязательный» mark of a
// regular payment. Everything else is counted again from the operations, subscriptions and the tax target.
import { z } from "zod";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const budgetLimitsTable = "ledger_budget_limits";
export const budgetMandatoryTable = "ledger_budget_mandatory";
export const budgetJournalTable = "ledger_budget_journal";
export const budgetTables = [budgetLimitsTable, budgetMandatoryTable, budgetJournalTable] as const;

export const budgetTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${budgetLimitsTable} (
    region TEXT NOT NULL CHECK(region IN ('ES', 'RU')), currency TEXT NOT NULL, category TEXT NOT NULL, from_month TEXT NOT NULL,
    minor TEXT, author TEXT NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY (region, currency, category, from_month)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${budgetMandatoryTable} (
    subscription_id TEXT PRIMARY KEY NOT NULL, mandatory INTEGER NOT NULL CHECK(mandatory IN (0, 1)), author TEXT NOT NULL, at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${budgetJournalTable} (
    sequence INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL,
    detail TEXT NOT NULL CHECK(json_valid(detail))
  ) STRICT;`;

const month = z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/u);
const category = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u);
const minor = z.string().regex(/^[1-9][0-9]{0,17}$/u).nullable();

/** Backup check: every limit version reads as one. */
export function verifyBudgetRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT currency, category, from_month, minor FROM main.${budgetLimitsTable}`).all()) {
    requireIntegrity(/^[A-Z]{3}$/u.test(String(row.currency)) && category.safeParse(row.category).success
      && month.safeParse(row.from_month).success && minor.safeParse(row.minor).success);
  }
  for (const row of db.prepare(`SELECT detail FROM main.${budgetJournalTable}`).all()) parseJson(row.detail);
}
