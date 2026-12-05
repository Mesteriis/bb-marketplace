// The state of a contract's month for every consumer of «счёт к выставлению / месяц закрыт, счёт не выпущен» (K1c):
// a month is invoiced when an invoice of the earlier way was issued for it or an issued Ledger invoice (not voided, not rectified to zero)
// holds its calculation line; a draft with that line is «черновик счёта есть». Read only; a missing table is no data.
import type { ImportDatabase } from "../import.ts";
import { annulledInvoices } from "../invoices/annulled.ts";

export type MonthState = "issued" | "draft" | "closed";
export type MonthRow = { month: string; version: number; state: MonthState };

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

/** Months a Ledger invoice of the contract bills by a calculation line: issued (not voided) or drafted. */
export function ledgerInvoicedMonths(db: ImportDatabase, contractId: string) {
  const months = new Map<string, "issued" | "draft">();
  if (!tableExists(db, "ledger_invoices")) return months;
  // Voided or rectified to zero (one definition, invoices/annulled.ts): the month is free again.
  const annulled = annulledInvoices(db);
  for (const row of db.prepare(`SELECT i.id, i.state, json_extract(line.value, '$.calculation.month') AS month
    FROM ledger_invoices i, json_each(i.body, '$.fields.lines') line
    WHERE json_extract(i.body, '$.fields.contractId')=? AND json_extract(line.value, '$.calculation.month') IS NOT NULL`).all(contractId)) {
    if (row.state === "issued" && annulled.has(String(row.id))) continue;
    const month = String(row.month);
    if (row.state === "issued") months.set(month, "issued");
    else if (!months.has(month)) months.set(month, "draft");
  }
  return months;
}

/** Every closed month of a contract up to `through` (inclusive): its latest version and whether it is invoiced. */
export function monthStates(db: ImportDatabase, contractId: string, through = "9999-12"): MonthRow[] {
  if (!tableExists(db, "ledger_billing_versions")) return [];
  const documents = tableExists(db, "ledger_billing_documents");
  const ledger = ledgerInvoicedMonths(db, contractId);
  return db.prepare(`SELECT v.month, MAX(v.version) AS version, ${documents ? `(SELECT COUNT(*) FROM ledger_billing_documents d
      WHERE d.contract_id=v.contract_id AND d.month=v.month AND json_extract(d.body, '$.kind')='issued')` : "0"} AS issued
    FROM ledger_billing_versions v WHERE v.contract_id=? AND v.month<=? GROUP BY v.month ORDER BY v.month`).all(contractId, through)
    .map(row => {
      const month = String(row.month);
      const state: MonthState = Number(row.issued) > 0 || ledger.get(month) === "issued" ? "issued" : ledger.get(month) === "draft" ? "draft" : "closed";
      return { month, version: Number(row.version), state };
    });
}

/** Whether a month is invoiced (the earlier way or by a Ledger invoice's calculation line). */
export function monthInvoiced(db: ImportDatabase, contractId: string, month: string) {
  return monthStates(db, contractId, month).some(row => row.month === month && row.state === "issued");
}
