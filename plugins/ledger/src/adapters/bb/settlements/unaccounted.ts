// What the tax estimates do not count yet, said beside the figure (review of the K1 audit, 5): the IRPF the clients
// withheld from the owner's fees is tax already paid, but 130 and 100 do not take it off yet.
import type { ImportDatabase } from "../import.ts";
import { readInvoiceCatalog } from "../invoices/catalog.ts";

const euros = (minor: bigint) => {
  const digits = minor.toString().padStart(3, "0");
  return `${digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, " ")},${digits.slice(-2)} €`;
};

/** The note on the year's withheld IRPF of issued Ledger invoices in euros; none without such a retention. */
export function retentionNotes(db: ImportDatabase, year: number) {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_invoices'").get()) return [];
  const total = readInvoiceCatalog(db).invoices
    .filter(row => row.retention && row.state === "issued" && row.currency === "EUR" && row.year === year)
    .reduce((sum, row) => sum + BigInt(row.retention!.minor), 0n);
  return total > 0n ? [`Не учтено: удержания IRPF клиентами ${euros(total)} за ${year} — это уже уплаченный налог, а оценка 130 и 100 его пока не вычитает.`] : [];
}
