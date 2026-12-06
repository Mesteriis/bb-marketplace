// Expenses «к компенсации» billed by issued manual invoices (K1): the invoice claims them as a month's calculation does.
// The claim is paid once the invoice's rest in the settlements register is 0, on the date of its last payment move.
import type { CompensationClaim } from "../../../core/expenses/compensation.ts";
import type { ImportDatabase } from "../import.ts";
import { annulledInvoices, rectifiedLines } from "../invoices/annulled.ts";

export function manualClaims(db: ImportDatabase, keyOf: (projectId: string, expenseId: string) => string) {
  const result = new Map<string, CompensationClaim>();
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_invoices'").get()) return result;
  const annulled = annulledInvoices(db);
  const rectified = rectifiedLines(db);
  for (const row of db.prepare(`SELECT i.id, l.key AS line, json_extract(l.value, '$.minor') AS minor, json_extract(i.body, '$.fields.contractId') AS contract, json_extract(i.body, '$.fields.clientId') AS client,
      coalesce(json_extract(i.body, '$.fields.period'), substr(json_extract(i.body, '$.fields.issuedOn'), 1, 7)) AS month,
      json_extract(l.value, '$.compensation.projectId') AS project, json_extract(l.value, '$.compensation.expenseId') AS expense,
      (SELECT sum(CAST(m.minor AS INTEGER)) FROM ledger_settlement_moves m WHERE m.invoice_id='manual:' || i.id) AS rest,
      (SELECT max(m.date) FROM ledger_settlement_moves m WHERE m.invoice_id='manual:' || i.id AND m.kind IN ('payment', 'fee', 'offset')) AS paid
    FROM ledger_invoices i JOIN json_each(i.body, '$.fields.lines') l
    WHERE i.state='issued' AND json_type(l.value, '$.compensation')='object'
`).all()) {
    // A voided invoice, or one rectified to zero, bills nothing: its expense is «к компенсации» again.
    if (annulled.has(String(row.id))) continue;
    // A compensation line a rectifying invoice took to zero bills nothing either (K1 audit).
    if (BigInt(String(row.minor)) + (rectified.get(String(row.id))?.get(Number(row.line)) ?? 0n) === 0n) continue;
    result.set(keyOf(String(row.project), String(row.expense)), {
      invoice: { contractId: String(row.contract), month: String(row.month) }, clientId: String(row.client),
      paidOn: row.rest !== null && Number(row.rest) <= 0 && row.paid !== null ? String(row.paid) : null,
    });
  }
  return result;
}
