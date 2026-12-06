// Receipts linked by payments over invoices (K1) as rows of the quarter package's confirmed payments: one row per
// invoice the receipt pays (the bank fee on the first), one for the advance. Unlinked payments are left out.
import type { ImportDatabase } from "../import.ts";
import { readInvoiceCatalog } from "../invoices/catalog.ts";
import { settlementPayment } from "../../../core/settlements/contract.ts";
import { paymentUnlinksTable, settlementPaymentsTable } from "./schema.ts";
import { parseBody } from "../parsed-body.ts";

export function settlementPaymentRows(db: ImportDatabase, account: string, from: string, until: string) {
  if (!db.prepare(`SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='${settlementPaymentsTable}'`).get()) return [];
  const payments = db.prepare(`SELECT sp.body, b.description FROM ${settlementPaymentsTable} sp
    JOIN ledger_bank_operations b ON b.account=sp.account AND b.id=sp.operation_id
    WHERE sp.account=? AND b.date>=? AND b.date<? AND NOT EXISTS (SELECT 1 FROM ${paymentUnlinksTable} su WHERE su.payment_id=sp.id)
    ORDER BY b.date, sp.operation_id`).all(account, from, until);
  if (!payments.length) return [];
  const invoices = new Map(readInvoiceCatalog(db).invoices.map(row => [row.id, row]));
  return payments.flatMap(row => {
    const payment = parseBody(settlementPayment, row.body);
    const base = { account: payment.account, id: payment.operationId, date: payment.date, currency: payment.currency, description: String(row.description) };
    const fee = BigInt(payment.feeMinor);
    const lines = payment.allocations.map((allocation, index) => {
      const invoice = invoices.get(allocation.invoiceId);
      const archive = allocation.invoiceId.startsWith("imported:") ? allocation.invoiceId.split(":")[1] : "ledger";
      return { ...base, net_minor: (BigInt(allocation.minor) - (index === 0 ? fee : 0n)).toString(), fee_minor: index === 0 ? payment.feeMinor : "0",
        archive, year: invoice?.year ?? Number(payment.date.slice(0, 4)), number: invoice?.number ?? allocation.invoiceId };
    });
    const advance = BigInt(payment.advanceMinor) - (payment.allocations.length ? 0n : fee);
    return [...lines, ...advance > 0n || (!payment.allocations.length && fee > 0n) ? [{ ...base, net_minor: advance.toString(),
      fee_minor: payment.allocations.length ? "0" : payment.feeMinor, archive: "anticipo", year: Number(payment.date.slice(0, 4)), number: "—" }] : []];
  });
}
