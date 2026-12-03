// Tables of «Налоги Испании»: only the owner's word — suppliers, invoice regimes, filed results, tax residence — and
// their journal. Everything else is counted again from the operations, expenses and invoices.
import { invoiceDecision, invoiceId } from "../../../core/spain-tax/invoices.ts";
import { filedInput } from "../../../core/spain-tax/contract.ts";
import { taxResidence } from "../../../core/spain-tax/residence.ts";
import { supplierDecision } from "../../../core/spain-tax/suppliers.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const spainSuppliersTable = "ledger_spain_tax_suppliers";
export const spainInvoicesTable = "ledger_spain_tax_invoices";
export const spainFiledTable = "ledger_spain_tax_filed";
export const taxResidenceTable = "ledger_tax_residence";
export const spainJournalTable = "ledger_spain_tax_journal";
export const spainTaxTables = [spainSuppliersTable, spainInvoicesTable, spainFiledTable, taxResidenceTable, spainJournalTable] as const;

export const spainTaxTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${spainSuppliersTable} (
    key TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${spainInvoicesTable} (
    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${spainFiledTable} (
    declaration_id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${taxResidenceTable} (
    year INTEGER PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${spainJournalTable} (
    sequence INTEGER PRIMARY KEY, actor_id TEXT NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL,
    detail TEXT NOT NULL CHECK(json_valid(detail))
  ) STRICT;`;

/** Backup check: every row reads as what it is and carries its own key. */
export function verifySpainTaxRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT key, body FROM main.${spainSuppliersTable}`).all()) {
    requireIntegrity(supplierDecision.safeParse(parseJson(row.body)).data?.key === row.key);
  }
  for (const row of db.prepare(`SELECT id, body FROM main.${spainInvoicesTable}`).all()) {
    const parsed = invoiceDecision.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed && invoiceId(parsed) === row.id);
  }
  for (const row of db.prepare(`SELECT declaration_id, body FROM main.${spainFiledTable}`).all()) {
    requireIntegrity(filedInput.safeParse(parseJson(row.body)).data?.declarationId === row.declaration_id);
  }
  for (const row of db.prepare(`SELECT year, body FROM main.${taxResidenceTable}`).all()) {
    requireIntegrity(taxResidence.safeParse(parseJson(row.body)).data?.year === row.year);
  }
  for (const row of db.prepare(`SELECT detail FROM main.${spainJournalTable}`).all()) parseJson(row.detail);
}
