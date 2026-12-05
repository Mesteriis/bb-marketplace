// The earlier bank reconciliation (one receipt ↔ one invoice) as a special case of a payment over invoices: an invoice
// in the register takes its rest from the register — whatever path paid it — and a receipt above the rest becomes the
// client's advance. Links of that path can be unlinked by reversal like any payment.
import type { ImportDatabase } from "../import.ts";
import { importedInvoiceId, issuedInvoiceId } from "../invoices/catalog.ts";
import { legacyTerms, type LegacyTerms } from "../../../core/settlements/contract.ts";
import { storedMoves } from "./register.ts";
import { legacyTermsTable, legacyUnlinksTable } from "./schema.ts";

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

/** The register's id of an invoice the earlier reconciliation names by (archive, year, number). */
export function legacyInvoiceId(issued: { contractId: string; month: string; version: number } | undefined,
  key: { archive: string; year: number; number: number | string }) {
  return issued ? issuedInvoiceId(issued) : importedInvoiceId(key);
}

/** One invoice by the register: amount, rest, what payments and fees took; `null` when the register does not hold it. */
export function registerInvoice(db: ImportDatabase, invoiceId: string) {
  const moves = storedMoves(db, { invoiceId });
  if (!moves.some(move => move.kind === "invoice")) return null;
  const sum = (kinds: readonly string[]) => moves.filter(move => kinds.includes(move.kind)).reduce((total, move) => total + BigInt(move.minor), 0n);
  return { invoiceId, totalMinor: sum(["invoice"]), restMinor: sum(["invoice", "void", "payment", "fee", "offset", "transfer"]),
    netMinor: -sum(["payment"]), feeMinor: -sum(["fee"]), closed: moves.some(move => move.kind === "void") };
}

/** How a receipt of `coveredMinor` (net and fee) splits on an invoice with `restMinor` left. */
export function legacySplit(invoiceId: string, restMinor: bigint, coveredMinor: bigint): LegacyTerms {
  const allocated = coveredMinor < restMinor ? coveredMinor : restMinor;
  return legacyTerms.parse({ invoiceId, restBeforeMinor: restMinor.toString(), allocatedMinor: allocated.toString(),
    advanceMinor: (coveredMinor - allocated).toString() });
}

export function writeLegacyTerms(db: ImportDatabase, account: string, id: string, terms: LegacyTerms) {
  db.prepare(`INSERT INTO ${legacyTermsTable} (account, id, body) VALUES (?, ?, ?)`).run(account, id, JSON.stringify(terms));
}

export function legacyUnlinked(db: ImportDatabase, account: string, id: string) {
  return tableExists(db, legacyUnlinksTable) && Boolean(db.prepare(`SELECT 1 FROM ${legacyUnlinksTable} WHERE account=? AND id=?`).get(account, id));
}

/** SQL condition: the link `alias` of `ledger_bank_payments` stands (was not unlinked). */
export function legacyStandingSql(db: ImportDatabase, alias: string) {
  return tableExists(db, legacyUnlinksTable)
    ? `NOT EXISTS (SELECT 1 FROM ${legacyUnlinksTable} lu WHERE lu.account=${alias}.account AND lu.id=${alias}.id)` : "1";
}
