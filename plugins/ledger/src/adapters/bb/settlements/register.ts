// The settlements register over the plugin's tables: the documents read as `SettlementDocument`s, posting (only the
// missing moves are written, never updated or deleted), the integrity check and the reads. Posting the whole set is the
// initial fill too: on an empty or a filled profile, as often as needed.
import { checkRegister, correctionsOf, postingOf, type StoredMove } from "../../../core/settlements/corrections.ts";
import {
  advanceOffset, legacyTerms, legacyUnlink, paymentUnlink, settlementPayment, settlementRepair,
} from "../../../core/settlements/contract.ts";
import { SettlementError } from "../../../core/settlements/payment.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { movesOf, retiredDocuments, type Move, type SettlementDocument } from "../../../core/settlements/posting.ts";
import { reconciliationInvoiceNumber } from "../../../core/reconciliation/invoice.ts";
import type { ImportDatabase } from "../import.ts";
import { importedInvoiceId, issuedInvoiceId, readInvoiceCatalog, type InvoiceCatalog } from "../invoices/catalog.ts";
import { invoiceTablesDdl } from "../invoices/schema.ts";
import { advanceWithVat, withoutVat } from "../invoices/billing-vat.ts";
import {
  advanceOffsetsTable, legacyTermsTable, legacyUnlinksTable, moveOf, paymentUnlinksTable, settlementMovesTable, settlementPaymentsTable, settlementRepairsTable, settlementTablesDdl,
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
  const duplicates: string[] = [];
  // A carried-over invoice with the number and year of one issued in Ledger for the same contract is that invoice:
  // it is replaced by it (payments to it go there), so the debt never counts twice.
  const issuedNumbers = new Map(catalog.invoices.filter(row => row.source !== "imported" && row.state !== "draft" && row.contractId)
    .map(row => [JSON.stringify([row.contractId, row.year, String(reconciliationInvoiceNumber(row.number))]), row]));
  for (const invoice of catalog.invoices) {
    if (invoice.state === "draft") continue;
    const scope = invoice.clientId && invoice.contractId ? { clientId: invoice.clientId, contractId: invoice.contractId, currency: invoice.currency } : null;
    if (!scope) unassigned.push(invoice.id);
    const twin = invoice.source === "imported" && scope
      ? issuedNumbers.get(JSON.stringify([invoice.contractId, invoice.year, String(reconciliationInvoiceNumber(invoice.number))])) : undefined;
    if (twin) duplicates.push(invoice.id);
    const voided = twin ? { id: twin.id, on: invoice.issuedOn > twin.issuedOn ? invoice.issuedOn : twin.issuedOn }
      : invoice.voided ? { id: invoice.voided.id, on: invoice.voided.on } : undefined;
    documents.push({ kind: "invoice", id: invoice.id, scope, date: invoice.issuedOn, totalMinor: invoice.totalMinor,
      ...voided ? { voided } : {}, ...twin ? { replacedBy: twin.id } : invoice.replacedBy ? { replacedBy: invoice.replacedBy } : {} });
  }
  if (tableExists(db, "ledger_bank_payments") && tableExists(db, "ledger_bank_operations")) {
    const terms = new Map(tableExists(db, legacyTermsTable) ? db.prepare(`SELECT account, id, body FROM ${legacyTermsTable}`).all()
      .map(row => [`${String(row.account)}\u0000${String(row.id)}`, legacyTerms.parse(JSON.parse(String(row.body)))]) : []);
    const unlinks = new Map(tableExists(db, legacyUnlinksTable) ? db.prepare(`SELECT account, id, body FROM ${legacyUnlinksTable}`).all()
      .map(row => [`${String(row.account)}\u0000${String(row.id)}`, legacyUnlink.parse(JSON.parse(String(row.body)))]) : []);
    for (const row of db.prepare(`SELECT p.account, p.id, p.archive, p.year, p.number, p.net_minor, p.fee_minor, p.receipt, b.date
      FROM ledger_bank_payments p JOIN ledger_bank_operations b USING (account, id) ORDER BY p.account, p.id`).all()) {
      const issued = (JSON.parse(String(row.receipt)) as { issued?: { contractId: string; month: string; version: number } }).issued;
      const invoiceId = issued ? issuedInvoiceId(issued)
        : importedInvoiceId({ archive: String(row.archive), year: Number(row.year), number: receiptNumber(row.number) });
      if (!byId.has(invoiceId)) continue;
      const opKey = `${String(row.account)}\u0000${String(row.id)}`;
      const split = terms.get(opKey);
      const unlink = unlinks.get(opKey);
      documents.push({ kind: "legacy_payment", account: String(row.account), operationId: String(row.id), invoiceId: split?.invoiceId ?? invoiceId, date: String(row.date),
        netMinor: String(row.net_minor), feeMinor: String(row.fee_minor),
        ...split ? { terms: { allocatedMinor: split.allocatedMinor, advanceMinor: split.advanceMinor } } : {},
        ...unlink ? { unlinked: { id: unlink.id, on: unlink.on } } : {} });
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
  return { documents, unassigned, duplicates, catalog };
}

export function expectedMoves(documents: readonly SettlementDocument[]): Move[] {
  return movesOf(documents).moves;
}

/** The stored register in insertion order within a day; empty before the tables exist. */
export function storedMoves(db: ImportDatabase, filter: { clientId?: string; contractId?: string; currency?: string; invoiceId?: string } = {}): StoredMove[] {
  if (!tableExists(db, settlementMovesTable)) return [];
  return db.prepare(`SELECT id, client_id, contract_id, currency, date, kind, invoice_id, document, minor, reverses, base FROM ${settlementMovesTable}
    WHERE (? IS NULL OR client_id=?) AND (? IS NULL OR contract_id=?) AND (? IS NULL OR currency=?) AND (? IS NULL OR invoice_id=?)
    ORDER BY date, rowid`).all(...[filter.clientId, filter.contractId, filter.currency, filter.invoiceId].flatMap(value => [value ?? null, value ?? null]))
    .map(moveOf);
}

/** Every stored move in insertion order: the order corrections read the move in force from. */
function insertionOrder(db: ImportDatabase): StoredMove[] {
  if (!tableExists(db, settlementMovesTable)) return [];
  return db.prepare(`SELECT id, client_id, contract_id, currency, date, kind, invoice_id, document, minor, reverses, base
    FROM ${settlementMovesTable} ORDER BY rowid`).all().map(moveOf);
}

function writer(db: ImportDatabase, postedAt: string) {
  const insert = db.prepare(`INSERT INTO ${settlementMovesTable}
    (id, client_id, contract_id, currency, date, kind, invoice_id, document, minor, reverses, posted_at, base) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  return (move: StoredMove) => insert.run(move.id, move.clientId, move.contractId, move.currency, move.date, move.kind, move.invoiceId,
    move.document, move.minor, move.reverses, postedAt, move.base);
}

/**
 * Posts every document: writes the moves of bases the register never had. A base already there is never rewritten,
 * even if its document now gives another move — the check shows that and a correction confirmed by the owner fixes
 * it. Returns how many moves were written.
 */
export function postSettlements(db: ImportDatabase, postedAt: string) {
  openSettlementTables(db);
  const { documents } = settlementDocuments(db);
  const { moves } = postingOf(insertionOrder(db), expectedMoves(documents), postedAt.slice(0, 10), retiredDocuments(documents));
  const write = writer(db, postedAt);
  for (const move of moves) write(move);
  return moves.length;
}

/** «Регистр = пересчёт из документов»: missing, extra, changed moves and invoices paid beyond their amount; repairs nothing. */
export function checkSettlements(db: ImportDatabase) {
  const { documents, unassigned, duplicates, catalog } = settlementDocuments(db);
  const stored = insertionOrder(db);
  const { moves, unassigned: payments } = movesOf(documents);
  return { ...checkRegister(stored, moves), unassigned, unassignedPayments: payments, withoutVat: withoutVat(db, catalog),
    advanceWithVat: advanceWithVat(db, stored), duplicates, moves: stored.length };
}

/** The correction a discrepancy needs, as the owner sees it before confirming; the token covers exactly these moves. */
export function previewRepair(db: ImportDatabase, on: string) {
  const { documents } = settlementDocuments(db);
  const { steps, moves } = correctionsOf(insertionOrder(db), expectedMoves(documents), on, "repair", retiredDocuments(documents));
  return { steps, moves: moves.length, token: sha256(JSON.stringify(["settlement-repair-v1", on, moves])) };
}

/** Applies the previewed correction: reversals and moves as they are now; nothing written before changes. */
export function applyRepair(db: ImportDatabase, input: { requestId: string; on: string; token: string; actor: string; at: string }) {
  const done = db.prepare(`SELECT body FROM ${settlementRepairsTable} WHERE id=?`).get(input.requestId);
  if (done) {
    const saved = settlementRepair.parse(JSON.parse(String(done.body)));
    if (saved.token === input.token && saved.on === input.on) return saved;
    throw new SettlementError("conflict", "Этот запрос уже провёл другое исправление.");
  }
  if (previewRepair(db, input.on).token !== input.token) throw new SettlementError("conflict", "Предпросмотр исправления устарел: посмотрите его снова.");
  const { documents } = settlementDocuments(db);
  const { steps, moves } = correctionsOf(insertionOrder(db), expectedMoves(documents), input.on, input.requestId, retiredDocuments(documents));
  const write = writer(db, input.at);
  for (const move of moves) write(move);
  const record = settlementRepair.parse({ id: input.requestId, on: input.on, token: input.token, steps: steps.length,
    recordedAt: input.at, recordedBy: input.actor });
  db.prepare(`INSERT INTO ${settlementRepairsTable} (id, body) VALUES (?, ?)`).run(record.id, JSON.stringify(record));
  return record;
}
