import type { BillingKey } from "../../../core/billing/contracts.ts";
import type { ImportDatabase } from "../import.ts";
import { manualInvoiceClaim } from "../invoices/claims.ts";

type ExpenseKey = { projectId: string; expenseId: string };

/** The month calculations holding the expense: the latest version of a month or an issued one. */
export function calculationClaim(db: ImportDatabase, key: BillingKey, expense: ExpenseKey) {
  const owners = db.prepare(`SELECT DISTINCT v.contract_id, v.month
    FROM ledger_billing_versions v JOIN json_each(v.body, '$.calculation.compensations') e
    WHERE json_extract(e.value, '$.projectId')=? AND json_extract(e.value, '$.expenseId')=?
      AND (v.version=(SELECT max(n.version) FROM ledger_billing_versions n
        WHERE n.contract_id=v.contract_id AND n.month=v.month)
        OR EXISTS (SELECT 1 FROM ledger_billing_documents d WHERE d.contract_id=v.contract_id
          AND d.month=v.month AND d.version=v.version AND json_extract(d.body, '$.kind')='issued'))`)
    .all(expense.projectId, expense.expenseId);
  if (owners.some(row => row.contract_id !== key.contractId || row.month !== key.month)) return "other";
  return owners.length ? "own" : "free";
}

/** As `calculationClaim`; an expense a manual invoice bills belongs to another document. */
export function expenseClaim(db: ImportDatabase, key: BillingKey, expense: ExpenseKey) {
  const claim = calculationClaim(db, key, expense);
  return claim !== "other" && manualInvoiceClaim(db, expense) ? "other" : claim;
}
