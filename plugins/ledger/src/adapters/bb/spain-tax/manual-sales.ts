// The sales manual invoices give to IVA and 349: each issued invoice by its date, one sale per line. A voided invoice
// adds the same sales with a minus (factura rectificativa):
// - voided in its own quarter — on the void date, netting there in 303 and 349;
// - voided later while its quarter is not filed — on the invoice's date: that quarter shows the base lowered;
// - voided later after its quarter was filed — on the void date: 303 of the void's quarter is lowered, the filed
//   quarter does not change, 349 carries a rectification of it.
// «Filed» is per model: 303 by a 303 of that quarter in the AEAT archive, 349 by a 349. When only one was filed, an
// intra-EU line's void is placed apart for each (`form`): the unfiled model shows its quarter lowered.
import { lineQuota, vatSalesOf } from "../../../core/invoices/model.ts";
import { clientTreatment, type VatClient } from "../../../core/spain-tax/clients.ts";
import type { VatSale } from "../../../core/spain-tax/quarter.ts";
import type { ImportDatabase } from "../import.ts";
import { domesticClients, readInvoiceCatalog } from "../invoices/catalog.ts";
import { partySnapshots } from "../invoices/parties.ts";
import type { FiledOn } from "./filings.ts";

const quarterOf = (day: string) => ({ year: Number(day.slice(0, 4)), quarter: Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1 });

export function manualSales(db: ImportDatabase, clientOf: (contractId: string) => VatClient | null, filed: FiledOn): VatSale[] {
  return manualTaxRows(db, clientOf, filed).map(row => row.sale);
}

/**
 * The one rule of a Ledger document's tax period (review of the K1 audit, 1): each sale of 303/349 with the document it
 * comes from — the invoice (its catalog id, `manual:<id>`), a rectifying invoice (its id) or a void (its id). 303, 349 and the quarter's
 * package (with its check) all read the period from here: an invoice by its operation's date, a correction by the
 * rules above.
 */
export type ManualTaxRow = { sale: VatSale; document: string; contractId: string;
  /** The original quarter's model was filed without a date: the correction is placed as made after it (not guessed). */
  undated?: { model: "303" | "349"; year: number; quarter: number } };
export function manualTaxRows(db: ImportDatabase, clientOf: (contractId: string) => VatClient | null, filed: FiledOn): ManualTaxRow[] {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_invoices'").get()
    || !db.prepare("SELECT 1 FROM ledger_invoices WHERE state='issued' LIMIT 1").get()) return [];
  const catalog = readInvoiceCatalog(db);
  const domestic = domesticClients(db);
  const fixed = partySnapshots(db);
  // When each correction was written: on the filing day it orders the correction against the filing.
  const recorded = new Map<string, string>();
  for (const table of ["ledger_invoice_rectifications", "ledger_invoice_voids"]) {
    if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(table)) continue;
    for (const row of db.prepare(`SELECT id, json_extract(body, '$.recordedAt') AS at FROM ${table}`).all()) recorded.set(String(row.id), String(row.at));
  }
  const result: ManualTaxRow[] = [];
  for (const invoice of catalog.invoices) {
    const stored = catalog.manual.get(invoice.id);
    if (!stored || invoice.state === "draft" || !invoice.contractId) continue;
    // The client as the invoice was issued with it (K1 audit); the registry only for an invoice issued before.
    const client = stored.parties?.client ?? fixed.get(invoice.id)?.client ?? clientOf(invoice.contractId);
    // The period of IVA is the operation's (devengo, tax audit 20): its own date when the invoice names one.
    const devengo = invoice.operationOn ?? invoice.issuedOn;
    const issued = quarterOf(devengo);
    for (const { index, vat, minor, rate, vatMinor } of vatSalesOf(stored, domestic(invoice.clientId ?? ""))) {
      // The number as the owner reads it: the series number when the contract has one (K1b).
      const base = { number: invoice.reference ?? invoice.number, client, currency: invoice.currency, ...vat === "client" ? {} : { treatment: vat },
        ...rate ? { quotaMinor: vatMinor, rate } : {} };
      const contractId = invoice.contractId;
      let undated: ManualTaxRow["undated"];
      const push = (document: string, ...sales: VatSale[]) => result.push(...sales.map(sale => ({ sale, document, contractId, ...undated ? { undated } : {} })));
      push(invoice.id, { ...base, id: `${invoice.id}:${index}`, date: devengo, minor });
      // Corrections of this line: each rectifying invoice on a part (K1c), then the void of what is left.
      const parts = (invoice.rectifications ?? []).flatMap(row => row.lines.filter(line => line.index === index)
        .map((line, at) => ({ id: `${invoice.id}:${index}:rect:${row.id}:${at}`, document: row.id, on: row.on, minor: line.minor.slice(1) })));
      const left = BigInt(minor) - parts.reduce((sum, part) => sum + BigInt(part.minor), 0n);
      const corrections = [...parts, ...invoice.voided && left > 0n ? [{ id: `${invoice.id}:${index}:void`, document: invoice.voided.id, on: invoice.voided.on, minor: left.toString() }] : []];
      // Each correction takes off the difference of the line's accumulated quotas (K1 audit), as the rectifying invoice did.
      const fixed = { rate: rate ?? null, vatMinor: vatMinor ?? "0" };
      let current = BigInt(minor);
      for (const correction of corrections) {
        const next = current - BigInt(correction.minor);
        const quota = (BigInt(lineQuota(minor, fixed, current)) - BigInt(lineQuota(minor, fixed, next))).toString();
        current = next;
        const reversal = { ...base, minor: `-${correction.minor}`, ...rate ? { quotaMinor: quota === "0" ? "0" : `-${quota}` } : {} };
        const voided = quarterOf(correction.on);
        const sameQuarter = voided.year === issued.year && voided.quarter === issued.quarter;
        // Filed by the day of the correction (review 2 of the K1 audit, 1): a correction made by the filing day is in the
        // filed form and stays in the original quarter; one made after it goes to its own period. Placed once, it
        // never moves when the quarter is filed later.
        // On the filing day itself the order of writing decides: written before the filing, it was in the figures filed.
        const filedBefore = (model: "303" | "349") => {
          if (sameQuarter) return false;
          const filing = filed(model, issued.year, issued.quarter);
          if (!filing) return false;
          if (filing.on === null) {
            undated ??= { model, year: issued.year, quarter: issued.quarter };
            return true;
          }
          return correction.on > filing.on || (correction.on === filing.on && (recorded.get(correction.document) ?? "") >= filing.at);
        };
        undated = undefined;
        const filed303 = filedBefore("303");
        const filed349 = filedBefore("349");
        const placed = (corrects: boolean) => ({ date: sameQuarter || corrects ? correction.on : devengo,
          ...corrects ? { rectifies: { ...issued, declaredMinor: "0" } } : {} });
        const intraEu = (vat === "client" ? client ? clientTreatment(client).kind : null : vat) === "eu_b2b";
        if (!intraEu) {
          // 349 has no line for a sale outside the EU: 303 alone decides, and there is nothing to rectify.
          push(correction.document, { ...reversal, id: correction.id, date: placed(filed303).date });
          continue;
        }
        if (filed303 === filed349) {
          push(correction.document, { ...reversal, id: correction.id, ...placed(filed303) });
          continue;
        }
        const { rectifies: _none, ...for303 } = { ...reversal, ...placed(filed303) };
        push(correction.document, { ...for303, id: `${correction.id}:303`, form: "303" }, { ...reversal, id: `${correction.id}:349`, ...placed(filed349), form: "349" });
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
