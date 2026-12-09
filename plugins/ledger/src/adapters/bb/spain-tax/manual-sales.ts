// The sales manual invoices give to IVA and 349, as documents: each issued invoice by its operation's date, one sale per
// line; each correction (a rectifying invoice on a part, the void of what is left) on its own day, pointing at the
// invoice it corrects (`origin`). Which period each counts in is not decided here: placed-sales.ts places every
// document of 303 and 349 by the one rule of a filing's recorded list (core/spain-tax/placement.ts).
import { lineQuota, vatSalesOf } from "../../../core/invoices/model.ts";
import { clientTreatment, type VatClient } from "../../../core/spain-tax/clients.ts";
import type { VatSale } from "../../../core/spain-tax/quarter.ts";
import type { ImportDatabase } from "../import.ts";
import { domesticClients, readInvoiceCatalog } from "../invoices/catalog.ts";
import { partySnapshots } from "../invoices/parties.ts";
import { readSaleRates } from "./sale-rates.ts";
import { autoRateNotes } from "./auto-rate.ts";

const quarterOf = (day: string) => ({ year: Number(day.slice(0, 4)), quarter: Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1 });

/**
 * A Ledger document's sale of 303/349 with the document it comes from — the invoice (its catalog id, `manual:<id>`), a
 * rectifying invoice (its id) or a void (its id) — and, for a correction, the corrected invoice's date (`origin`).
 */
export type ManualTaxRow = { sale: VatSale; document: string; contractId: string; origin?: { date: string } };
export function manualTaxRows(db: ImportDatabase, clientOf: (contractId: string) => VatClient | null): ManualTaxRow[] {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_invoices'").get()
    || !db.prepare("SELECT 1 FROM ledger_invoices WHERE state='issued' LIMIT 1").get()) return [];
  const catalog = readInvoiceCatalog(db);
  const domestic = domesticClients(db);
  const fixed = partySnapshots(db);
  const rates = readSaleRates(db);
  const notes = autoRateNotes(db);
  const result: ManualTaxRow[] = [];
  for (const invoice of catalog.invoices) {
    const stored = catalog.manual.get(invoice.id);
    if (!stored || invoice.state === "draft" || !invoice.contractId) continue;
    // The client as the invoice was issued with it (K1 audit); the registry only for an invoice issued before.
    const client = stored.parties?.client ?? fixed.get(invoice.id)?.client ?? clientOf(invoice.contractId);
    // The period of IVA is the operation's (devengo, tax audit 20): its own date when the invoice names one.
    const devengo = invoice.operationOn ?? invoice.issuedOn;
    const contractId = invoice.contractId;
    for (const { index, vat, minor, rate, vatMinor } of vatSalesOf(stored, domestic(invoice.clientId ?? ""))) {
      // The number as the owner reads it: the series number when the contract has one (K1b).
      const base = { number: invoice.reference ?? invoice.number, client, currency: invoice.currency, ...vat === "client" ? {} : { treatment: vat },
        ...rate ? { quotaMinor: vatMinor, rate } : {}, ...invoice.currency !== "EUR" && rates.has(invoice.id) ? { fx: rates.get(invoice.id)! } : {},
        ...invoice.currency !== "EUR" && notes.has(invoice.id) ? { fxNote: notes.get(invoice.id)! } : {} };
      result.push({ sale: { ...base, id: `${invoice.id}:${index}`, date: devengo, minor }, document: invoice.id, contractId });
      // Corrections of this line: each rectifying invoice on a part (K1c), then the void of what is left.
      const parts = (invoice.rectifications ?? []).flatMap(row => row.lines.filter(line => line.index === index)
        .map((line, at) => ({ id: `${invoice.id}:${index}:rect:${row.id}:${at}`, document: row.id, on: row.on, minor: line.minor.slice(1) })));
      const left = BigInt(minor) - parts.reduce((sum, part) => sum + BigInt(part.minor), 0n);
      const corrections = [...parts, ...invoice.voided && left > 0n ? [{ id: `${invoice.id}:${index}:void`, document: invoice.voided.id, on: invoice.voided.on, minor: left.toString() }] : []];
      // Each correction takes off the difference of the line's accumulated quotas (K1 audit), as the rectifying invoice did.
      const quotaOf = { rate: rate ?? null, vatMinor: vatMinor ?? "0" };
      let current = BigInt(minor);
      for (const correction of corrections) {
        const next = current - BigInt(correction.minor);
        const quota = (BigInt(lineQuota(minor, quotaOf, current)) - BigInt(lineQuota(minor, quotaOf, next))).toString();
        current = next;
        result.push({ sale: { ...base, id: correction.id, date: correction.on, minor: `-${correction.minor}`, ...rate ? { quotaMinor: quota === "0" ? "0" : `-${quota}` } : {} },
          document: correction.document, contractId, origin: { date: devengo } });
      }
    }
  }
  return result;
}

/**
 * The base each rectification corrects: the last one declared for that client and quarter — the quarter's intra-EU
 * sales in 349 in the rectification's currency plus the rectifications of it filed in earlier quarters (those of the
 * same quarter share one line).
 */
export function withDeclaredBases(sales: readonly VatSale[]): VatSale[] {
  const euB2b = (sale: VatSale) => sale.form !== "303"
    && (sale.treatment ?? (sale.client ? clientTreatment(sale.client).kind : null)) === "eu_b2b";
  const index = (day: string) => quarterOf(day).year * 4 + quarterOf(day).quarter;
  return sales.map(sale => {
    if (!sale.rectifies) return sale;
    const { year, quarter } = sale.rectifies;
    const target = year * 4 + quarter;
    // One currency: 349 is in euros; a sale in another currency never adds to a euro base (nor the reverse).
    const declared = sales.filter(other => other.client?.id === sale.client?.id && other.currency === sale.currency && euB2b(other) && (other.rectifies
      ? other.rectifies.year * 4 + other.rectifies.quarter === target && index(other.date) < index(sale.date)
      : index(other.date) === target))
      .reduce((sum, other) => sum + BigInt(other.minor), 0n);
    return { ...sale, rectifies: { year, quarter, declaredMinor: (declared > 0n ? declared : 0n).toString() } };
  });
}
