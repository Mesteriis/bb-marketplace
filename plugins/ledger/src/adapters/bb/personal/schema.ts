// Tables of the personal operations. They follow the owner's accounts in snapshots; a label row refers to its bank
// operation, so an operation that exists is the only thing a label can describe.
import { storedCategory } from "../../../core/personal/categories.ts";
import { ownerLabel } from "../../../core/personal/label.ts";
import { checkRule } from "../../../core/personal/rules.ts";
import { z } from "zod";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const personalLabelsTable = "ledger_personal_labels";
export const personalCategoriesTable = "ledger_personal_categories";
export const personalRulesTable = "ledger_personal_rules";
export const personalJournalTable = "ledger_personal_journal";
export const personalTables = [personalLabelsTable, personalCategoriesTable, personalRulesTable, personalJournalTable] as const;

/**
 * A label row exists once the operation has passed the rules (on import, or on the first read after a restore);
 * `rule` is what a rule set then or on «Применить к прошлым», `owner` is the owner's own fields.
 */
export const personalTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${personalLabelsTable} (
    account TEXT NOT NULL, id TEXT NOT NULL,
    rule TEXT CHECK(rule IS NULL OR json_valid(rule)), owner TEXT CHECK(owner IS NULL OR json_valid(owner)), at TEXT NOT NULL,
    PRIMARY KEY (account, id),
    FOREIGN KEY (account, id) REFERENCES ledger_bank_operations (account, id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${personalCategoriesTable} (
    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${personalRulesTable} (
    id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
    applied TEXT CHECK(applied IS NULL OR json_valid(applied))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${personalJournalTable} (
    sequence INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL,
    detail TEXT NOT NULL CHECK(json_valid(detail))
  ) STRICT;`;

export const ruleLabel = z.strictObject({
  sphere: ownerLabel.shape.sphere.unwrap().nullable(), category: z.string().nullable(), ruleId: z.string(),
  reason: z.string().nullable().optional(),
});
export const appliedRule = z.strictObject({ token: z.hash("sha256"), changed: z.int().nonnegative() });

/** Backup check: every stored body reads as what it claims to be. */
export function verifyPersonalRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT rule, owner FROM main.${personalLabelsTable}`).all()) {
    requireIntegrity((row.rule === null || ruleLabel.safeParse(parseJson(row.rule)).success)
      && (row.owner === null || ownerLabel.safeParse(parseJson(row.owner)).success));
  }
  for (const row of db.prepare(`SELECT id, body FROM main.${personalCategoriesTable}`).all()) {
    requireIntegrity(storedCategory.safeParse(parseJson(row.body)).data?.id === row.id);
  }
  for (const row of db.prepare(`SELECT id, body, applied FROM main.${personalRulesTable}`).all()) {
    let id: string | undefined;
    try {
      id = checkRule(parseJson(row.body)).id;
    } catch {
      id = undefined;
    }
    requireIntegrity(id === row.id
      && (row.applied === null || appliedRule.safeParse(parseJson(row.applied)).success));
  }
}
