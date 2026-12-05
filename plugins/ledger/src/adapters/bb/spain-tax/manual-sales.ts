// The sales manual invoices give to IVA and 349: each issued invoice by its date, one sale per line. A voided invoice
// adds the same sales with a minus (factura rectificativa):
// - voided in its own quarter — on the void date, netting there in 303 and 349;
// - voided later while its quarter is not filed — on the invoice's date: that quarter shows the base lowered;
// - voided later after its quarter was filed (303 or 349 in the AEAT archive) — on the void date: 303 of the void's
//   quarter is lowered, the filed quarter does not change, 349 carries a rectification of it.
import { vatSalesOf } from "../../../core/invoices/model.ts";
import { clientTreatment, type VatClient } from "../../../core/spain-tax/clients.ts";
import type { VatSale } from "../../../core/spain-tax/quarter.ts";
import type { ImportDatabase } from "../import.ts";
import { domesticClients, readInvoiceCatalog } from "../invoices/catalog.ts";

const quarterOf = (day: string) => ({ year: Number(day.slice(0, 4)), quarter: Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1 });

export function manualSales(db: ImportDatabase, clientOf: (contractId: string) => VatClient | null,
  filed: (year: number, quarter: number) => boolean): VatSale[] {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_invoices'").get()
    || !db.prepare("SELECT 1 FROM ledger_invoices WHERE state='issued' LIMIT 1").get()) return [];
  const catalog = readInvoiceCatalog(db);
  const domestic = domesticClients(db);
  const result: VatSale[] = [];
  for (const invoice of catalog.invoices) {
    const stored = catalog.manual.get(invoice.id);
    if (!stored || invoice.state === "draft" || !invoice.contractId) continue;
    const client = clientOf(invoice.contractId);
    const issued = quarterOf(invoice.issuedOn);
    for (const { index, vat, minor, rate, vatMinor } of vatSalesOf(stored, domestic(invoice.clientId ?? ""))) {
      const base = { number: invoice.number, client, currency: invoice.currency, ...vat === "client" ? {} : { treatment: vat },
        ...rate ? { quotaMinor: vatMinor } : {} };
      result.push({ ...base, id: `${invoice.id}:${index}`, date: invoice.issuedOn, minor });
      if (!invoice.voided) continue;
      const voided = quarterOf(invoice.voided.on);
      const sameQuarter = voided.year === issued.year && voided.quarter === issued.quarter;
      const correctsFiled = !sameQuarter && filed(issued.year, issued.quarter);
      result.push({ ...base, id: `${invoice.id}:${index}:void`, date: sameQuarter || correctsFiled ? invoice.voided.on : invoice.issuedOn,
        minor: `-${minor}`, ...rate ? { quotaMinor: vatMinor === "0" ? "0" : `-${vatMinor}` } : {},
        ...correctsFiled ? { rectifies: { ...issued, declaredMinor: "0" } } : {} });
    }
  }
  return result;
}

/** The base each rectification corrects: what that client's intra-EU sales of the filed quarter came to. */
export function withDeclaredBases(sales: readonly VatSale[]): VatSale[] {
  const euB2b = (sale: VatSale) => (sale.treatment ?? (sale.client ? clientTreatment(sale.client).kind : null)) === "eu_b2b";
  return sales.map(sale => {
    if (!sale.rectifies) return sale;
    const { year, quarter } = sale.rectifies;
    const declared = sales.filter(other => !other.rectifies && other.client?.id === sale.client?.id && euB2b(other)
      && quarterOf(other.date).year === year && quarterOf(other.date).quarter === quarter)
      .reduce((sum, other) => sum + BigInt(other.minor), 0n);
    return { ...sale, rectifies: { year, quarter, declaredMinor: (declared > 0n ? declared : 0n).toString() } };
  });
}
