// Tables of «IRPF»: only the owner's word — fixed assets and the year's decisions. The journal is the one of «Налоги
// Испании». Everything else is counted again from the operations, expenses and invoices.
import { fixedAsset } from "../../../core/irpf/assets.ts";
import { lowValueRule } from "../../../core/irpf/low-value.ts";
import { irpfYearSettings } from "../../../core/irpf/settings.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const irpfAssetsTable = "ledger_irpf_assets";
export const irpfYearsTable = "ledger_irpf_years";
/** The tables of 56170d9f; the escaso valor versions came after them. */
export const irpfFirstTables = [irpfAssetsTable, irpfYearsTable] as const;
export const irpfRulesTable = "ledger_irpf_low_value_rules";
export const irpfTables = [...irpfFirstTables, irpfRulesTable] as const;

export const irpfTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${irpfAssetsTable} (
    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${irpfYearsTable} (
    year INTEGER PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${irpfRulesTable} (
    "from" TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;`;

/** Backup check: every row reads as what it is and carries its own key. */
export function verifyIrpfRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, body FROM main.${irpfAssetsTable}`).all()) {
    requireIntegrity(fixedAsset.safeParse(parseJson(row.body)).data?.id === row.id);
  }
  for (const row of db.prepare(`SELECT year, body FROM main.${irpfYearsTable}`).all()) {
    requireIntegrity(irpfYearSettings.safeParse(parseJson(row.body)).data?.year === row.year);
  }
  for (const row of db.prepare(`SELECT "from" AS key, body FROM main.${irpfRulesTable}`).all()) {
    const parsed = lowValueRule.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed?.from === row.key && parsed?.setBy === "owner");
  }
}
