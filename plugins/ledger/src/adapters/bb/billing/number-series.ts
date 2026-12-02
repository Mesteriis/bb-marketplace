import type { InvoiceKey } from "../../../core/reconciliation/invoice.ts";
import type { ImportDatabase } from "../import.ts";

type InvoiceSource = { contractId: string; month: string; version: number } | { archive: string };

export function annualInvoiceNumberTaken(db: ImportDatabase, { year, number }: Pick<InvoiceKey, "year" | "number">,
  source: InvoiceSource) {
  const tables = db.prepare(`SELECT name FROM main.sqlite_schema
    WHERE type='table' AND name IN ('ledger_billing_documents', 'imported_invoices')`).all();
  const issued = "contractId" in source ? source : null;
  const imported = "archive" in source ? source : null;

  // Billing metadata stores trimmed strings. Numeric keys have one canonical decimal spelling.
  if (tables.some(row => row.name === "ledger_billing_documents") && db.prepare(`SELECT 1 FROM main.ledger_billing_documents
    WHERE json_extract(body, '$.kind')='issued'
      AND substr(json_extract(body, '$.issuedOn'), 1, 4)=? AND json_extract(body, '$.number')=?
      AND (? IS NULL OR (contract_id, month, version)<>(?, ?, ?))
    LIMIT 1`).get(String(year).padStart(4, "0"), String(number), issued?.contractId ?? null,
    issued?.contractId ?? null, issued?.month ?? null, issued?.version ?? null)) return true;

  return typeof number === "number" && tables.some(row => row.name === "imported_invoices") &&
    Boolean(db.prepare(`SELECT 1 FROM main.imported_invoices
      WHERE year=? AND number=? AND (? IS NULL OR archive<>?) LIMIT 1`)
      .get(year, number, imported?.archive ?? null, imported?.archive ?? null));
}
