// The settlements register over the plugin's tables: the documents read as `SettlementDocument`s, posting (only the
// missing moves are written, never updated or deleted), the integrity check and the reads. Posting the whole set is the
// initial fill too: on an empty or a filled profile, as often as needed.
import { reconcileRegister } from "../../../core/settlements/balance.ts";
import { advanceOffset, paymentUnlink, settlementPayment } from "../../../core/settlements/contract.ts";
import { postingsOf, type Move, type SettlementDocument } from "../../../core/settlements/posting.ts";
import type { ImportDatabase } from "../import.ts";
import { importedInvoiceId, issuedInvoiceId, readInvoiceCatalog, type InvoiceCatalog } from "../invoices/catalog.ts";
import { invoiceTablesDdl } from "../invoices/schema.ts";
import {
  advanceOffsetsTable, moveOf, paymentUnlinksTable, settlementMovesTable, settlementPaymentsTable, settlementTablesDdl,
} from "./schema.ts";

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

/** Creates the invoice and register tables (idempotent). */
export function openSettlementTables(db: ImportDatabase) {
  db.exec(invoiceTablesDdl);
  db.exec(settlementTablesDdl);
}

/** A receipt number as the earlier reconciliation stored it: a whole number bound from JavaScript may read as REAL. */
function receiptNumber(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) ? String(value) : String(value);
}

/** Every document of the register as it stands, with the invoices it was read from. */
export function settlementDocuments(db: ImportDatabase, catalog: InvoiceCatalog = readInvoiceCatalog(db)) {
  const documents: SettlementDocument[] = [];
  const byId = new Map(catalog.invoices.map(row => [row.id, row]));
  const unassigned: string[] = [];
  for (const invoice of catalog.invoices) {
    if (invoice.state === "draft") continue;
    if (!invoice.clientId || !invoice.contractId) {
      unassigned.push(invoice.id);
      continue;
    }
    documents.push({ kind: "invoice", id: invoice.id, clientId: invoice.clientId, contractId: invoice.contractId, currency: invoice.currency,
      date: invoice.issuedOn, totalMinor: invoice.totalMinor, ...invoice.voided ? { voided: { id: invoice.voided.id, on: invoice.voided.on } } : {} });
  }
  if (tableExists(db, "ledger_bank_payments") && tableExists(db, "ledger_bank_operations")) {
    for (const row of db.prepare(`SELECT p.account, p.id, p.archive, p.year, p.number, p.net_minor, p.fee_minor, p.receipt, b.date
      FROM ledger_bank_payments p JOIN ledger_bank_operations b USING (account, id) ORDER BY p.account, p.id`).all()) {
      const issued = (JSON.parse(String(row.receipt)) as { issued?: { contractId: string; month: string; version: number } }).issued;
      const invoiceId = issued ? issuedInvoiceId(issued)
        : importedInvoiceId({ archive: String(row.archive), year: Number(row.year), number: receiptNumber(row.number) });
      const invoice = byId.get(invoiceId);
      if (!invoice?.clientId || !invoice.contractId) continue;
      documents.push({ kind: "legacy_payment", clientId: invoice.clientId, contractId: invoice.contractId, currency: invoice.currency,
        account: String(row.account), operationId: String(row.id), invoiceId, date: String(row.date),
        netMinor: String(row.net_minor), feeMinor: String(row.fee_minor) });
    }
  }
  if (tableExists(db, settlementPaymentsTable)) {
    const unlinks = new Map(db.prepare(`SELECT payment_id, body FROM ${paymentUnlinksTable}`).all()
      .map(row => [String(row.payment_id), paymentUnlink.parse(JSON.parse(String(row.body)))]));
    for (const row of db.prepare(`SELECT body FROM ${settlementPaymentsTable} ORDER BY id`).all()) {
      const payment = settlementPayment.parse(JSON.parse(String(row.body)));
      const unlink = unlinks.get(payment.id);
      documents.push({ kind: "payment", id: payment.id, clientId: payment.clientId, contractId: payment.contractId, currency: payment.currency,
        account: payment.account, operationId: payment.operationId, date: payment.date, feeMinor: payment.feeMinor,
        allocations: payment.allocations, advanceMinor: payment.advanceMinor, ...unlink ? { unlinked: { id: unlink.id, on: unlink.on } } : {} });
    }
    for (const row of db.prepare(`SELECT body FROM ${advanceOffsetsTable} ORDER BY id`).all()) {
      const offset = advanceOffset.parse(JSON.parse(String(row.body)));
      documents.push({ kind: "offset", id: offset.id, clientId: offset.clientId, contractId: offset.contractId, currency: offset.currency,
        date: offset.on, invoiceId: offset.invoiceId, minor: offset.minor });
    }
  }
  return { documents, unassigned, catalog };
}

export function expectedMoves(documents: readonly SettlementDocument[]): Move[] {
  return documents.flatMap(postingsOf);
}

/** The stored register; empty before the tables exist. */
export function storedMoves(db: ImportDatabase, filter: { clientId?: string; contractId?: string; currency?: string; invoiceId?: string } = {}): Move[] {
  if (!tableExists(db, settlementMovesTable)) return [];
  return db.prepare(`SELECT id, client_id, contract_id, currency, date, kind, invoice_id, document, minor, reverses FROM ${settlementMovesTable}
    WHERE (? IS NULL OR client_id=?) AND (? IS NULL OR contract_id=?) AND (? IS NULL OR currency=?) AND (? IS NULL OR invoice_id=?)
    ORDER BY date, rowid`).all(...[filter.clientId, filter.contractId, filter.currency, filter.invoiceId].flatMap(value => [value ?? null, value ?? null]))
    .map(moveOf);
}

/**
 * Posts every document: writes the moves the register lacks, by id. A move already there is never rewritten, even if
 * its document now gives another one — the check shows that. Returns how many moves were written.
 */
export function postSettlements(db: ImportDatabase, postedAt: string) {
  openSettlementTables(db);
  const known = new Set(db.prepare(`SELECT id FROM ${settlementMovesTable}`).all().map(row => String(row.id)));
  const insert = db.prepare(`INSERT INTO ${settlementMovesTable}
    (id, client_id, contract_id, currency, date, kind, invoice_id, document, minor, reverses, posted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let written = 0;
  for (const move of expectedMoves(settlementDocuments(db).documents)) {
    if (known.has(move.id)) continue;
    insert.run(move.id, move.clientId, move.contractId, move.currency, move.date, move.kind, move.invoiceId, move.document, move.minor,
      move.reverses, postedAt);
    known.add(move.id);
    written++;
  }
  return written;
}

/** «Регистр = пересчёт из документов»: reports missing, extra and changed moves; repairs nothing. */
export function checkSettlements(db: ImportDatabase) {
  const { documents, unassigned } = settlementDocuments(db);
  const stored = storedMoves(db);
  return { ...reconcileRegister(stored, expectedMoves(documents)), unassigned, moves: stored.length };
}
