// Tables of the invoice document (manual invoices, their originals, voiding documents). Kept verbatim: backups
// fingerprint this DDL.
import { invoiceDocument, invoiceRectification, invoiceSeries, invoiceVoid, manualInvoice, partySnapshot } from "../../../core/invoices/model.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import { sha256 } from "../mactower-snapshot.ts";
import type { ImportDatabase } from "../import.ts";

export const invoicesTable = "ledger_invoices";
export const invoiceFilesTable = "ledger_invoice_files";
export const invoiceVoidsTable = "ledger_invoice_voids";
/** A contract's series code and the last numbers used before Ledger, by year (K1b). */
export const invoiceSeriesTable = "ledger_invoice_series";
/** Documents at an invoice (K1b): time report, act, compensation annex, payment receipt; never changed once written. */
export const invoiceDocumentsTable = "ledger_invoice_documents";
export const invoiceTables = [invoicesTable, invoiceFilesTable, invoiceVoidsTable] as const;
/** K1b: series and documents at an invoice — a snapshot layer of their own after the register's. */
/** K1c: rectifying invoices on a part of the sum. */
export const invoiceRectificationsTable = "ledger_invoice_rectifications";
/** K1c: the PDF printed once for each issued invoice, rectifying invoice and document at an invoice. */
export const invoicePrintsTable = "ledger_invoice_prints";
export const invoiceNumberingTables = [invoiceSeriesTable, invoiceDocumentsTable, invoiceRectificationsTable, invoicePrintsTable] as const;
/** The client's parties fixed for invoices not issued by the new path (review of the K1 audit, 2–3), by catalog id. */
export const invoicePartiesTable = "ledger_invoice_parties";
export const invoicePartiesTables = [invoicePartiesTable] as const;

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
  CREATE TABLE IF NOT EXISTS ${invoiceSeriesTable} (
    contract_id TEXT PRIMARY KEY NOT NULL, code TEXT NOT NULL UNIQUE, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${invoiceDocumentsTable} (
    id TEXT PRIMARY KEY NOT NULL, invoice_id TEXT NOT NULL, k INTEGER NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
    UNIQUE (invoice_id, k)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${invoicePrintsTable} (
    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), pdf BLOB NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${invoiceRectificationsTable} (
    id TEXT PRIMARY KEY NOT NULL, invoice_id TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
    FOREIGN KEY (invoice_id) REFERENCES ${invoicesTable}(id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${invoicePartiesTable} (
    invoice_id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;`;

/** Backup check: every row reads as what it is and carries its own key; an original matches its checksum. */
export function verifyInvoiceRows(db: ImportDatabase) {
  if (db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(invoicePartiesTable)) {
    for (const row of db.prepare(`SELECT body FROM main.${invoicePartiesTable}`).all()) requireIntegrity(partySnapshot.safeParse(parseJson(row.body)).success);
  }
  for (const row of db.prepare(`SELECT id, state, body FROM main.${invoicesTable}`).all()) {
    const parsed = manualInvoice.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed?.id === row.id && parsed?.state === row.state);
  }
  for (const row of db.prepare(`SELECT invoice_id, revision, body, pdf FROM main.${invoiceFilesTable}`).all()) {
    const body = parseJson(row.body) as { revision?: unknown; sha256?: unknown; bytes?: unknown } | null;
    requireIntegrity(body && body.revision === row.revision && row.pdf instanceof Uint8Array && body.bytes === row.pdf.length
      && body.sha256 === sha256(row.pdf));
  }
  for (const row of db.prepare(`SELECT contract_id, code, body FROM main.${invoiceSeriesTable}`).all()) {
    const parsed = invoiceSeries.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed?.contractId === row.contract_id && parsed?.code === row.code);
  }
  for (const row of db.prepare(`SELECT id, invoice_id, k, body FROM main.${invoiceDocumentsTable}`).all()) {
    const parsed = invoiceDocument.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed?.id === row.id && parsed?.invoiceId === row.invoice_id && parsed?.k === row.k);
  }
  for (const row of db.prepare(`SELECT id, body, pdf FROM main.${invoicePrintsTable}`).all()) {
    const body = parseJson(row.body) as { id?: unknown; sha256?: unknown; bytes?: unknown } | null;
    requireIntegrity(body && body.id === row.id && row.pdf instanceof Uint8Array && body.bytes === row.pdf.length && body.sha256 === sha256(row.pdf));
  }
  for (const row of db.prepare(`SELECT id, invoice_id, body FROM main.${invoiceRectificationsTable}`).all()) {
    const parsed = invoiceRectification.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed?.id === row.id && parsed?.invoiceId === row.invoice_id);
  }
  for (const row of db.prepare(`SELECT id, invoice_id, body FROM main.${invoiceVoidsTable}`).all()) {
    const parsed = invoiceVoid.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed?.id === row.id && parsed?.invoiceId === row.invoice_id);
  }
}
