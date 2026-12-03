// Tables of the subscriptions: only the owner's decisions. What is found is counted again from the operations.
import { decision } from "../../../core/subscriptions/model.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const subscriptionDecisionsTable = "ledger_subscription_decisions";
export const subscriptionJournalTable = "ledger_subscription_journal";
export const subscriptionTables = [subscriptionDecisionsTable, subscriptionJournalTable] as const;

export const subscriptionTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${subscriptionDecisionsTable} (
    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${subscriptionJournalTable} (
    sequence INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL,
    detail TEXT NOT NULL CHECK(json_valid(detail))
  ) STRICT;`;

/** Backup check: every decision reads as one and carries its own id. */
export function verifySubscriptionRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, body FROM main.${subscriptionDecisionsTable}`).all()) {
    requireIntegrity(decision.safeParse(parseJson(row.body)).data?.id === row.id);
  }
  for (const row of db.prepare(`SELECT detail FROM main.${subscriptionJournalTable}`).all()) {
    parseJson(row.detail);
  }
}
