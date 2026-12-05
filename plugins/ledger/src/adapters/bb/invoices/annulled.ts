// Manual invoices that stand as voided (K1c review): a voiding document, or rectifying invoices that took the whole
// total. The definition is the invoice's view (core/invoices/model.ts, `manualView`); every consumer reads it here.
import { invoiceRectification, invoiceVoid, manualInvoice, manualView, type InvoiceRectification } from "../../../core/invoices/model.ts";
import type { ImportDatabase } from "../import.ts";
import { domesticClients } from "./catalog.ts";
import { invoiceRectificationsTable, invoicesTable, invoiceVoidsTable } from "./schema.ts";

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

/** Ids (without the `manual:` prefix) of issued manual invoices that stand as voided. */
export function annulledInvoices(db: ImportDatabase) {
  const result = new Set<string>();
  if (!tableExists(db, invoicesTable)) return result;
  const voids = new Map(tableExists(db, invoiceVoidsTable) ? db.prepare(`SELECT invoice_id, body FROM ${invoiceVoidsTable}`).all()
    .map(row => [String(row.invoice_id), invoiceVoid.parse(JSON.parse(String(row.body)))]) : []);
  const corrections = new Map<string, InvoiceRectification[]>();
  if (tableExists(db, invoiceRectificationsTable)) {
    for (const row of db.prepare(`SELECT body FROM ${invoiceRectificationsTable} ORDER BY rowid`).all()) {
      const record = invoiceRectification.parse(JSON.parse(String(row.body)));
      corrections.set(record.invoiceId, [...corrections.get(record.invoiceId) ?? [], record]);
    }
  }
  const domestic = domesticClients(db);
  for (const row of db.prepare(`SELECT body FROM ${invoicesTable} WHERE state='issued'`).all()) {
    const invoice = manualInvoice.parse(JSON.parse(String(row.body)));
    const view = manualView(invoice, voids.get(invoice.id) ?? null, 0, domestic(invoice.fields.clientId), null, corrections.get(invoice.id) ?? []);
    if (view.state === "void") result.add(invoice.id);
  }
  return result;
}

/**
 * What rectifying invoices took off each line (K1 audit): invoice id (without `manual:`) → line index → signed sum. A
 * line whose rest is 0 bills nothing any more — its expense is free, documents made after leave it out.
 */
export function rectifiedLines(db: ImportDatabase) {
  const result = new Map<string, Map<number, bigint>>();
  if (!tableExists(db, invoiceRectificationsTable)) return result;
  for (const row of db.prepare(`SELECT body FROM ${invoiceRectificationsTable}`).all()) {
    const record = invoiceRectification.parse(JSON.parse(String(row.body)));
    const lines = result.get(record.invoiceId) ?? new Map<number, bigint>();
    for (const line of record.lines) lines.set(line.index, (lines.get(line.index) ?? 0n) + BigInt(line.minor));
    result.set(record.invoiceId, lines);
  }
  return result;
}
