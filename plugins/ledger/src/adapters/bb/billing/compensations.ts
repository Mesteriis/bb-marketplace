import type { BillingKey } from "../../../core/billing/contracts.ts";
import type { ImportDatabase } from "../import.ts";

type ExpenseKey = { projectId: string; expenseId: string };

export function expenseClaim(db: ImportDatabase, key: BillingKey, expense: ExpenseKey) {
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

export function expenseEligibility(db: ImportDatabase, key: BillingKey, expense: ExpenseKey & { date: string }) {
  const claim = expenseClaim(db, key, expense);
  if (claim === "other") return "claimed";
  if (!expense.date.startsWith(key.month)) return "unavailable";
  const candidates = db.prepare(`SELECT DISTINCT s.id FROM ledger_registry_records r
    JOIN ledger_registry_records s ON s.kind='settlement' AND s.id=json_extract(r.body, '$.contractId')
    WHERE r.kind='rate' AND json_extract(r.body, '$.projectId')=?
      AND json_extract(s.body, '$.contour')='autonomo'
      AND json_extract(r.body, '$.startsOn')<=?
      AND (json_extract(r.body, '$.endsBefore') IS NULL OR json_extract(r.body, '$.endsBefore')>?)`)
    .all(expense.projectId, expense.date, expense.date);
  if (!candidates.some(row => row.id === key.contractId)) return "unavailable";
  return claim === "free" && candidates.length > 1 ? "ambiguous" : "assigned";
}
