import type { ImportDatabase } from "../import.ts";

export function annualInvoiceNumberTaken(db: ImportDatabase, contractId: string, year: number, number: number | string) {
  if (typeof number !== "number") return false;

  // Numbers normalized to integers have a single decimal spelling in billing metadata.
  const otherIssued = db.prepare(`SELECT 1 FROM main.ledger_billing_documents
    WHERE contract_id<>? AND json_extract(body, '$.kind')='issued'
      AND substr(json_extract(body, '$.issuedOn'), 1, 4)=? AND json_extract(body, '$.number')=?
    LIMIT 1`).get(contractId, String(year).padStart(4, "0"), String(number));
  if (otherIssued) return true;

  const importedTable = db.prepare("SELECT 1 FROM main.sqlite_schema WHERE name='imported_invoices' AND type='table'").get();
  return Boolean(importedTable && db.prepare("SELECT 1 FROM main.imported_invoices WHERE year=? AND number=? LIMIT 1")
    .get(year, number));
}
