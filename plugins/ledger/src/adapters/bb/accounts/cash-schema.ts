// Tables of the cash wallets: the owner's counts of a wallet's balance and the ATM operations he said are not cash.
// They follow the escaso valor versions in snapshots; the operations a count spreads live in `ledger_bank_operations`.
import { z } from "zod";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const cashCountsTable = "ledger_cash_counts";
export const cashDismissedTable = "ledger_cash_dismissed";
export const cashCountVersionsTable = "ledger_cash_count_versions";
export const cashTables = [cashCountsTable, cashDismissedTable, cashCountVersionsTable] as const;

export const cashTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${cashCountsTable} (
    wallet TEXT NOT NULL, on_date TEXT NOT NULL, minor TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
    author TEXT NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY (wallet, on_date)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${cashDismissedTable} (
    account TEXT NOT NULL, id TEXT NOT NULL, author TEXT NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY (account, id),
    FOREIGN KEY (account, id) REFERENCES ledger_bank_operations (account, id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${cashCountVersionsTable} (
    wallet TEXT NOT NULL, on_date TEXT NOT NULL, version INTEGER NOT NULL, minor TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
    author TEXT NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY (wallet, on_date, version)
  ) STRICT;`;

const minor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/u);
const signed = z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/u);
/** What a count keeps besides its balance: the period it closed and how the owner spread the difference. */
export const countBody = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/u), previous: z.strictObject({ on: z.iso.date(), minor }).nullable(), opening: z.boolean(),
  inMinor: minor, outMinor: minor, spentMinor: signed, token: z.hash("sha256"),
  lines: z.strictObject({ category: z.string().nullable(), minor: z.string().regex(/^[1-9][0-9]{0,17}$/u) }).array().max(20),
  explanation: z.string().max(200).nullable(), operations: z.int().nonnegative(),
  /** Counted again after a late confirmation: 2, 3… (absent — the first). */
  version: z.int().min(2).optional(),
  /** A confirmation inside its period came after it: to be counted again before any later count. */
  stale: z.literal(true).optional(),
});
export type CountBody = z.output<typeof countBody>;

/** Backup check: every count reads as one. */
export function verifyCashRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT on_date, minor, body FROM main.${cashCountsTable}
    UNION ALL SELECT on_date, minor, body FROM main.${cashCountVersionsTable}`).all()) {
    requireIntegrity(countBody.safeParse(parseJson(row.body)).success && minor.safeParse(row.minor).success
      && z.iso.date().safeParse(row.on_date).success);
  }
}
