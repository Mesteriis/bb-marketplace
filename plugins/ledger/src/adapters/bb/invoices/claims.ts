// An expense «к компенсации» billed by a manual invoice (draft or issued, not voided): no month close or other manual
// invoice may bill it again.
import type { ImportDatabase } from "../import.ts";

type ExpenseKey = { projectId: string; expenseId: string };

export function manualInvoiceClaim(db: ImportDatabase, expense: ExpenseKey, except?: string): string | null {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_invoices'").get()) return null;
  const row = db.prepare(`SELECT i.id FROM ledger_invoices i JOIN json_each(i.body, '$.fields.lines') l
    WHERE json_extract(l.value, '$.compensation.projectId')=? AND json_extract(l.value, '$.compensation.expenseId')=?
      AND (? IS NULL OR i.id<>?) AND NOT EXISTS (SELECT 1 FROM ledger_invoice_voids v WHERE v.invoice_id=i.id) LIMIT 1`)
    .get(expense.projectId, expense.expenseId, except ?? null, except ?? null);
  return row ? String(row.id) : null;
}
