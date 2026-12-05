// The originals of a Ledger invoice (K1c): the PDFs attached to it and the one Ledger printed at issue, each with its
// checksum, for the quarter's package. Read only.
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { invoiceFilesTable } from "./schema.ts";

export function invoiceOriginals(db: ImportDatabase, invoiceId: string) {
  if (!invoiceId.startsWith("manual:")) return [];
  const id = invoiceId.slice("manual:".length);
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(invoiceFilesTable)) return [];
  return db.prepare(`SELECT revision, body, pdf FROM ${invoiceFilesTable} WHERE invoice_id=? ORDER BY revision`).all(id).map(row => {
    const bytes = new Uint8Array(row.pdf as Uint8Array);
    const name = String((JSON.parse(String(row.body)) as { name?: unknown }).name ?? `invoice-${row.revision}.pdf`);
    if ((JSON.parse(String(row.body)) as { sha256?: unknown }).sha256 !== sha256(bytes)) throw new Error("Оригинал счёта не прошёл проверку целостности.");
    return { id: `${invoiceId}:${String(row.revision)}`, name, sha256: sha256(bytes), bytes };
  });
}
