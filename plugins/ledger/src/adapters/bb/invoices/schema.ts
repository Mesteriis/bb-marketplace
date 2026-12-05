// Tables of the invoice document (manual invoices, their originals, voiding documents). Kept verbatim: backups
// fingerprint this DDL.
import { billingVat, invoiceVoid, manualInvoice } from "../../../core/invoices/model.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import { sha256 } from "../mactower-snapshot.ts";
import type { ImportDatabase } from "../import.ts";

export const invoicesTable = "ledger_invoices";
export const invoiceFilesTable = "ledger_invoice_files";
export const invoiceVoidsTable = "ledger_invoice_voids";
/** Spanish IVA fixed on an invoice of a month's calculation issued after K1 (the calculation itself has none). */
export const invoiceVatTable = "ledger_invoice_vat";
/** Facts of the register itself: since when invoices of a month's calculation carry IVA in their total. */
export const settlementMetaTable = "ledger_settlement_meta";
export const invoiceTables = [invoicesTable, invoiceFilesTable, invoiceVoidsTable, invoiceVatTable, settlementMetaTable] as const;

export const invoiceTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${invoicesTable} (
    id TEXT PRIMARY KEY NOT NULL, state TEXT NOT NULL CHECK(state IN ('draft', 'issued')), body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${invoiceFilesTable} (
    invoice_id TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), pdf BLOB NOT NULL,
    PRIMARY KEY (invoice_id, revision),
    FOREIGN KEY (invoice_id) REFERENCES ${invoicesTable}(id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${invoiceVoidsTable} (
    id TEXT PRIMARY KEY NOT NULL, invoice_id TEXT NOT NULL UNIQUE, body TEXT NOT NULL CHECK(json_valid(body)),
    FOREIGN KEY (invoice_id) REFERENCES ${invoicesTable}(id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${invoiceVatTable} (
    invoice_id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${settlementMetaTable} (
    key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL
  ) STRICT;`;

/** Backup check: every row reads as what it is and carries its own key; an original matches its checksum. */
export function verifyInvoiceRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, state, body FROM main.${invoicesTable}`).all()) {
    const parsed = manualInvoice.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed?.id === row.id && parsed?.state === row.state);
  }
  for (const row of db.prepare(`SELECT invoice_id, revision, body, pdf FROM main.${invoiceFilesTable}`).all()) {
    const body = parseJson(row.body) as { revision?: unknown; sha256?: unknown; bytes?: unknown } | null;
    requireIntegrity(body && body.revision === row.revision && row.pdf instanceof Uint8Array && body.bytes === row.pdf.length
      && body.sha256 === sha256(row.pdf));
  }
  for (const row of db.prepare(`SELECT invoice_id, body FROM main.${invoiceVatTable}`).all()) {
    requireIntegrity(billingVat.safeParse(parseJson(row.body)).data?.invoiceId === row.invoice_id);
  }
  for (const row of db.prepare(`SELECT key, value FROM main.${settlementMetaTable}`).all()) {
    requireIntegrity(row.key === "vatSince" && typeof row.value === "string" && !Number.isNaN(Date.parse(row.value)));
  }
  for (const row of db.prepare(`SELECT id, invoice_id, body FROM main.${invoiceVoidsTable}`).all()) {
    const parsed = invoiceVoid.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed?.id === row.id && parsed?.invoiceId === row.invoice_id);
  }
}
