// A receipt linked by a standing payment over invoices (not unlinked) is a client's payment wherever the earlier
// `ledger_bank_payments` link counts: income of model 130, «client_payment», the unmatched list, the month checks.
import type { ImportDatabase } from "../import.ts";
import { readInvoiceCatalog } from "../invoices/catalog.ts";
import { paymentUnlinksTable, settlementPaymentsTable } from "./schema.ts";

/** SQL condition: the operation `alias.account`/`alias.id` is linked by a standing payment over invoices. */
export function settlementLinkedSql(alias: string) {
  return `EXISTS (SELECT 1 FROM ${settlementPaymentsTable} sp WHERE sp.account=${alias}.account AND sp.operation_id=${alias}.id
    AND NOT EXISTS (SELECT 1 FROM ${paymentUnlinksTable} su WHERE su.payment_id=sp.id))`;
}

export function settlementLinked(db: ImportDatabase, account: string, id: string) {
  if (!db.prepare(`SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='${settlementPaymentsTable}'`).get()) return false;
  return Boolean(db.prepare(`SELECT 1 FROM ${settlementPaymentsTable} sp WHERE sp.account=? AND sp.operation_id=?
    AND NOT EXISTS (SELECT 1 FROM ${paymentUnlinksTable} su WHERE su.payment_id=sp.id)`).get(account, id));
}

/**
 * Standing payments over invoices by operation key (`account\u0000id`), shaped as the earlier link (the first invoice's
 * year and number) so «Личные финансы» and the tax reads treat both alike. Reads the invoices only when there are any.
 */
export function settlementLinks(db: ImportDatabase, keyOf: (account: string, id: string) => string) {
  const result = new Map<string, { archive: string; year: number; number: string }>();
  if (!db.prepare(`SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='${settlementPaymentsTable}'`).get()) return result;
  const rows = db.prepare(`SELECT sp.account, sp.operation_id, json_extract(sp.body, '$.allocations[0].invoiceId') AS invoice
    FROM ${settlementPaymentsTable} sp WHERE NOT EXISTS (SELECT 1 FROM ${paymentUnlinksTable} su WHERE su.payment_id=sp.id)`).all();
  if (!rows.length) return result;
  const invoices = new Map(readInvoiceCatalog(db).invoices.map(row => [row.id, row]));
  for (const row of rows) {
    const invoice = typeof row.invoice === "string" ? invoices.get(row.invoice) : undefined;
    result.set(keyOf(String(row.account), String(row.operation_id)),
      { archive: "settlement", year: invoice?.year ?? 0, number: invoice?.number ?? "аванс" });
  }
  return result;
}

/** Keys (`account\u0000id`) of the operations standing payments over invoices link. */
export function settlementLinkedKeys(db: ImportDatabase) {
  if (!db.prepare(`SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='${settlementPaymentsTable}'`).get()) return new Set<string>();
  return new Set(db.prepare(`SELECT sp.account, sp.operation_id FROM ${settlementPaymentsTable} sp
    WHERE NOT EXISTS (SELECT 1 FROM ${paymentUnlinksTable} su WHERE su.payment_id=sp.id)`).all()
    .map(row => `${String(row.account)}\u0000${String(row.operation_id)}`));
}
