// An expense «к компенсации» billed by a manual invoice (draft or issued, in force): no month close or other manual
// invoice may bill it again. An invoice voided or rectified to zero bills nothing (one definition: annulled.ts).
import type { ImportDatabase } from "../import.ts";
import { annulledInvoices } from "./annulled.ts";

type ExpenseKey = { projectId: string; expenseId: string };

export function manualInvoiceClaim(db: ImportDatabase, expense: ExpenseKey, except?: string): string | null {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_invoices'").get()) return null;
  const annulled = annulledInvoices(db);
  const row = db.prepare(`SELECT i.id FROM ledger_invoices i JOIN json_each(i.body, '$.fields.lines') l
    WHERE json_extract(l.value, '$.compensation.projectId')=? AND json_extract(l.value, '$.compensation.expenseId')=?
      AND (? IS NULL OR i.id<>?)`).all(expense.projectId, expense.expenseId, except ?? null, except ?? null)
    .find(found => !annulled.has(String(found.id)));
  return row ? String(row.id) : null;
}
