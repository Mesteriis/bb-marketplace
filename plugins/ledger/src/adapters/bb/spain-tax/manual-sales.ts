// The sales manual invoices give to IVA and 349: each issued invoice by its date, lines of one regime as one sale; a
// voided invoice adds the same sales with a minus on its void date (factura rectificativa).
import { vatSalesOf } from "../../../core/invoices/model.ts";
import type { VatClient } from "../../../core/spain-tax/clients.ts";
import type { VatSale } from "../../../core/spain-tax/quarter.ts";
import type { ImportDatabase } from "../import.ts";
import { domesticClients, readInvoiceCatalog } from "../invoices/catalog.ts";

export function manualSales(db: ImportDatabase, clientOf: (contractId: string) => VatClient | null): VatSale[] {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_invoices'").get()
    || !db.prepare("SELECT 1 FROM ledger_invoices WHERE state='issued' LIMIT 1").get()) return [];
  const catalog = readInvoiceCatalog(db);
  const domestic = domesticClients(db);
  const result: VatSale[] = [];
  for (const invoice of catalog.invoices) {
    const stored = catalog.manual.get(invoice.id);
    if (!stored || invoice.state === "draft" || !invoice.contractId) continue;
    const client = clientOf(invoice.contractId);
    for (const { index, vat, minor, rate, vatMinor } of vatSalesOf(stored, domestic(invoice.clientId ?? ""))) {
      const base = { number: invoice.number, client, currency: invoice.currency, ...vat === "client" ? {} : { treatment: vat },
        ...rate ? { quotaMinor: vatMinor } : {} };
      result.push({ ...base, id: `${invoice.id}:${index}`, date: invoice.issuedOn, minor });
      if (invoice.voided) result.push({ ...base, id: `${invoice.id}:${index}:void`, date: invoice.voided.on, minor: `-${minor}`,
        ...rate ? { quotaMinor: vatMinor === "0" ? "0" : `-${vatMinor}` } : {} });
    }
  }
  return result;
}
