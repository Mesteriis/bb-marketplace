// The invoice as a document: one read view over invoices issued from a month's calculation, invoices carried over from
// MacTower and manual (external) invoices on any amount. A manual invoice is a draft until issued; an issued one never
// changes, a mistake is undone by a separate voiding document.
import { z } from "zod";
import { expense } from "../expenses/contracts.ts";
import { id } from "../registry/model.ts";

export const invoiceCurrencies = ["EUR", "RUB", "USD", "GBP", "CHF"] as const;
/**
 * IVA of a line by the existing sale regimes of «Налоги Испании»: `client` — by the client's type in the registry, as any
 * other invoice; `domestic` — IVA 21 %; `eu_b2b` — intra-EU service, 349 key S; `non_eu` — not subject (art. 69 LIVA).
 */
export const invoiceVat = z.enum(["client", "domestic", "eu_b2b", "non_eu"]);
export type InvoiceVat = z.output<typeof invoiceVat>;

const text = z.string().trim().min(1).max(2000);
/** The largest line and invoice total: 999 999 999,99 in the invoice's currency. */
export const maxInvoiceMinor = 99_999_999_999n;
const positive = z.string().regex(/^[1-9][0-9]{0,10}$/).refine(value => BigInt(value) <= maxInvoiceMinor,
  { message: "Сумма не больше 999 999 999,99." });
/** Spanish IVA rates (Ley 37/1992 arts. 90–91): general, reduced, super-reduced. */
export const vatRates = ["21", "10", "4"] as const;
export const vatRate = z.enum(vatRates);
export type VatRate = z.output<typeof vatRate>;

/** IVA of a base at a rate, rounded half a cent away from zero per line (as the quarter's quota). */
export function vatOf(baseMinor: string, rate: VatRate) {
  const base = BigInt(baseMinor);
  const value = (base < 0n ? -base : base) * BigInt(rate);
  const quota = (value + 50n) / 100n;
  return (base < 0n ? -quota : quota).toString();
}
export const invoiceNumber = z.string().trim().min(1).max(64).regex(/^[^\x00-\x1f\x7f]+$/u);
export const invoicePeriod = z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/);

export const invoiceLine = z.strictObject({
  description: text, minor: positive, vat: invoiceVat,
  /** The IVA rate of a `domestic` line (21 % unless reduced); a `client` line of a Spanish client takes 21 % at issue. */
  rate: vatRate.optional(),
  /** An expense «к компенсации» this line bills: it counts as billed and closes when the invoice is paid in full. */
  compensation: z.strictObject({ projectId: expense.shape.projectId, expenseId: expense.shape.id }).optional(),
});
export type InvoiceLine = z.output<typeof invoiceLine>;

/** What the owner enters for a manual invoice. */
export const manualInvoiceFields = z.strictObject({
  clientId: id, contractId: id, number: invoiceNumber, issuedOn: z.iso.date(), period: invoicePeriod.nullable(),
  currency: z.enum(invoiceCurrencies), lines: z.array(invoiceLine).min(1).max(100), note: z.string().trim().max(2000),
}).refine(value => new Set(value.lines.flatMap(line => line.compensation ? [JSON.stringify(line.compensation)] : [])).size
  === value.lines.filter(line => line.compensation).length, { message: "Расход указан в счёте дважды." })
  .refine(value => value.lines.every(line => line.rate === undefined || line.vat === "domestic"), { message: "Ставка IVA — только у строки с IVA." })
  .refine(value => value.lines.reduce((sum, line) => sum + BigInt(line.minor) + (line.vat === "domestic" ? BigInt(vatOf(line.minor, line.rate ?? "21")) : 0n), 0n)
    <= maxInvoiceMinor, { message: "Итог счёта не больше 999 999 999,99." });
export type ManualInvoiceFields = z.output<typeof manualInvoiceFields>;

/** A stored manual invoice: the owner's fields, the state and who wrote it. */
/** IVA of each line fixed at issue: the rate and the sum, or none (no Spanish IVA). */
export const lineVat = z.strictObject({ rate: vatRate.nullable(), vatMinor: z.string().regex(/^(0|[1-9][0-9]{0,10})$/) });
export type LineVat = z.output<typeof lineVat>;

export const manualInvoice = z.strictObject({
  id: z.uuid(), state: z.enum(["draft", "issued"]), revision: z.int().positive(), fields: manualInvoiceFields,
  createdAt: z.iso.datetime(), createdBy: id, issuedAt: z.iso.datetime().nullable(), issuedBy: id.nullable(),
  /** Set at issue, one per line; absent on a draft. */
  vat: z.array(lineVat).max(100).optional(),
}).refine(value => value.state === "draft" || value.vat?.length === value.fields.lines.length, { message: "У выпущенного счёта нет IVA строк." });
export type ManualInvoice = z.output<typeof manualInvoice>;

/** IVA fixed on an invoice of a month's calculation at its issue: the calculation's total is the base. */
export const billingVat = z.strictObject({
  invoiceId: z.string().min(1).max(600), rate: vatRate, baseMinor: z.string().regex(/^[1-9][0-9]{0,17}$/),
  vatMinor: z.string().regex(/^(0|[1-9][0-9]{0,17})$/), recordedAt: z.iso.datetime(),
});
export type BillingVat = z.output<typeof billingVat>;

/** The voiding document: a separate record pointing at the invoice; the invoice itself stays as issued. */
export const invoiceVoid = z.strictObject({
  id: z.uuid(), invoiceId: z.uuid(), on: z.iso.date(), reason: text, recordedAt: z.iso.datetime(), recordedBy: id,
});
export type InvoiceVoid = z.output<typeof invoiceVoid>;

export const invoiceSources = ["issued", "imported", "manual"] as const;
export type InvoiceSource = typeof invoiceSources[number];

export const invoiceView = z.strictObject({
  id: z.string(), source: z.enum(invoiceSources), clientId: z.string().nullable(), contractId: z.string().nullable(),
  number: z.string(), year: z.int(), issuedOn: z.iso.date(),
  /** `period_end` — an invoice carried over without an issue date is dated the period's last day, as IVA counts it. */
  dated: z.enum(["issued", "period_end"]), period: z.string().nullable(), currency: z.string(), totalMinor: z.string(),
  state: z.enum(["draft", "issued", "void"]), voided: z.strictObject({ id: z.string(), on: z.iso.date(), reason: z.string() }).nullable(),
  lines: z.array(z.strictObject({ description: z.string(), minor: z.string(), vat: invoiceVat,
    /** Spanish IVA of the line: the rate and the sum (fixed at issue; estimated on a draft). */
    rate: vatRate.nullable().optional(), vatMinor: z.string().optional() })), note: z.string().nullable(),
  /** The base before IVA when the total holds Spanish IVA. */
  baseMinor: z.string().optional(),
  files: z.int().nonnegative(), revision: z.int().nonnegative(),
  /** An invoice of a month's calculation replaced by the one issued for a newer version: its payments move there. */
  replacedBy: z.string().optional(),
});
export type InvoiceView = z.output<typeof invoiceView>;

export function invoiceTotal(lines: readonly Pick<InvoiceLine, "minor">[]) {
  return lines.reduce((sum, line) => sum + BigInt(line.minor), 0n).toString();
}

/**
 * IVA of each line: a `domestic` line at its rate, a `client` line at 21 % when the client is Spanish (`domesticClient`),
 * others none. On an issued invoice it is the IVA fixed at issue.
 */
export function lineVatOf(invoice: Pick<ManualInvoice, "fields" | "vat">, domesticClient: boolean): LineVat[] {
  if (invoice.vat) return invoice.vat;
  return invoice.fields.lines.map(line => {
    const rate = line.vat === "domestic" ? line.rate ?? "21" : line.vat === "client" && domesticClient ? "21" : null;
    return { rate, vatMinor: rate ? vatOf(line.minor, rate) : "0" };
  });
}

/** The last day of a `YYYY-MM` period. */
export function periodEnd(period: string) {
  const [year, month] = period.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/** The view of a manual invoice; `voided` comes from its voiding document; `domesticClient` — a Spanish client. */
export function manualView(invoice: ManualInvoice, voided: InvoiceVoid | null, files: number, domesticClient = false): InvoiceView {
  const { fields } = invoice;
  const vat = lineVatOf(invoice, domesticClient);
  const base = BigInt(invoiceTotal(fields.lines));
  const iva = vat.reduce((sum, line) => sum + BigInt(line.vatMinor), 0n);
  return {
    id: `manual:${invoice.id}`, source: "manual", clientId: fields.clientId, contractId: fields.contractId, number: fields.number,
    year: Number(fields.issuedOn.slice(0, 4)), issuedOn: fields.issuedOn, dated: "issued", period: fields.period, currency: fields.currency,
    totalMinor: (base + iva).toString(), state: voided ? "void" : invoice.state,
    voided: voided ? { id: voided.id, on: voided.on, reason: voided.reason } : null,
    lines: fields.lines.map(({ description, minor, vat: regime }, index) => ({ description, minor, vat: regime,
      ...vat[index].rate ? { rate: vat[index].rate, vatMinor: vat[index].vatMinor } : {} })),
    note: fields.note || null, files, revision: invoice.revision, ...iva ? { baseMinor: base.toString() } : {},
  };
}

/**
 * The sales a manual invoice gives to IVA, one per line (the quota is per line, as on the invoice): a line with Spanish
 * IVA is `domestic` at its rate and quota; others keep their regime.
 */
export function vatSalesOf(invoice: Pick<ManualInvoice, "fields" | "vat">, domesticClient: boolean) {
  const vat = lineVatOf(invoice, domesticClient);
  return invoice.fields.lines.map((line, index) => ({ index, vat: vat[index].rate ? "domestic" as const : line.vat,
    minor: line.minor, rate: vat[index].rate, vatMinor: vat[index].vatMinor }));
}
