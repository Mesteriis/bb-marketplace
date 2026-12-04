// Tables of «IRPF»: only the owner's word — fixed assets and the year's decisions. The journal is the one of «Налоги
// Испании». Everything else is counted again from the operations, expenses and invoices.
import { fixedAsset } from "../../../core/irpf/assets.ts";
import { irpfYearSettings } from "../../../core/irpf/settings.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const irpfAssetsTable = "ledger_irpf_assets";
export const irpfYearsTable = "ledger_irpf_years";
export const irpfTables = [irpfAssetsTable, irpfYearsTable] as const;

export const irpfTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${irpfAssetsTable} (
    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${irpfYearsTable} (
    year INTEGER PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;`;

/** Backup check: every row reads as what it is and carries its own key. */
export function verifyIrpfRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, body FROM main.${irpfAssetsTable}`).all()) {
    requireIntegrity(fixedAsset.safeParse(parseJson(row.body)).data?.id === row.id);
  }
  for (const row of db.prepare(`SELECT year, body FROM main.${irpfYearsTable}`).all()) {
    requireIntegrity(irpfYearSettings.safeParse(parseJson(row.body)).data?.year === row.year);
  }
}
