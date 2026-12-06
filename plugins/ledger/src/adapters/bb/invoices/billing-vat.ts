// A warning about Spanish IVA the register does not hold (K1 adds IVA only to manual invoices, where the rate and sum are
// written in the document at issue): an invoice of a month's calculation or carried over, for a Spanish client — its total
// (as its PDF) has no IVA. The client's money beyond its invoices is `clientExcess` (settlements/receivables.ts).
import type { ImportDatabase } from "../import.ts";
import { domesticClients, type InvoiceCatalog } from "./catalog.ts";

/** Invoices to Spanish clients whose total has no IVA: issued from a month's calculation or carried over. */
export function withoutVat(db: ImportDatabase, catalog: InvoiceCatalog) {
  const domestic = domesticClients(db);
  return catalog.invoices.filter(row => (row.source === "issued" || row.source === "imported") && row.state !== "draft"
    && row.clientId !== null && domestic(row.clientId) && row.baseMinor === undefined).map(row => row.id);
}
