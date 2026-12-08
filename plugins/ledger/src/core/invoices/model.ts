// The invoice as a document: one read view over invoices issued from a month's calculation, invoices carried over from
// MacTower and manual (external) invoices on any amount. A manual invoice is a draft until issued; an issued one never
// changes, a mistake is undone by a separate voiding document.
import { z } from "zod";
import { expense } from "../expenses/contracts.ts";
import { id } from "../registry/model.ts";
import { formatInvoiceNumber, seriesCode } from "./numbering.ts";
import { lineQuantity, unitPrice } from "./line-quantity.ts";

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

/**
 * The kind of a line (K1b): the month's calculation, a markup agreed with the client, an expense «к компенсации»,
 * anything else. A line of K1 without a kind reads as `compensation` when it names an expense, `other` otherwise.
 */
export const invoiceLineKinds = ["calculation", "markup", "compensation", "other"] as const;
export const invoiceLineKind = z.enum(invoiceLineKinds);
export type InvoiceLineKind = z.output<typeof invoiceLineKind>;

export const invoiceLine = z.strictObject({
  kind: invoiceLineKind.optional(),
  description: text, minor: positive, vat: invoiceVat,
  /** The month's calculation this line bills (its version); the sum is the calculation's total and never changes. */
  calculation: z.strictObject({ month: invoicePeriod, version: z.int().positive() }).optional(),
  /** The IVA rate of a `domestic` line (21 % unless reduced); a `client` line of a Spanish client takes 21 % at issue. */
  rate: vatRate.optional(),
  /** An expense «к компенсации» this line bills: it counts as billed and closes when the invoice is paid in full. */
  compensation: z.strictObject({ projectId: expense.shape.projectId, expenseId: expense.shape.id }).optional(),
  /**
   * What a compensation is (tax audit 23): `suplido` — paid in the client's name and on its order, out of the IVA base
   * (LIVA art. 78.Tres.3.º); `rebilled` — the owner's cost billed on, in the base by the line's regime. Absent — not set.
   */
  compensationKind: z.enum(["suplido", "rebilled"]).optional(),
  /** Quantity and unit price without tax (form 2, line-quantity.ts): optional, together; quantity × price = `minor`. */
  quantity: lineQuantity.optional(),
  unitPrice: unitPrice.optional(),
});
export type InvoiceLine = z.output<typeof invoiceLine>;

/** The kind of a line, a line of K1 without one included. */
export const lineKindOf = (line: Pick<InvoiceLine, "kind" | "compensation">): InvoiceLineKind => line.kind ?? (line.compensation ? "compensation" : "other");

const invoiceFieldsShape = {
  clientId: id, contractId: id, issuedOn: z.iso.date(), period: invoicePeriod.nullable(),
  /** The date of the operation (devengo) when it is not the issue's (tax audit 20): it prints, and 303/349 count by it. */
  operationOn: z.iso.date().nullable().optional(),
  currency: z.enum(invoiceCurrencies), lines: z.array(invoiceLine).min(1).max(100), note: z.string().trim().max(2000),
};
type FieldsBase = { lines: InvoiceLine[] };
const linesAgree = <T extends z.ZodType<FieldsBase>>(schema: T) => schema.refine(
  value => value.lines.every(line => (lineKindOf(line) === "compensation") === Boolean(line.compensation)
    && (lineKindOf(line) === "calculation") === Boolean(line.calculation)),
  { message: "Вид строки не совпадает с её ссылкой (расчёт месяца или расход)." })
  .refine(value => new Set(value.lines.flatMap(line => line.calculation ? [line.calculation.month] : [])).size
    === value.lines.filter(line => line.calculation).length, { message: "Расчёт месяца указан в счёте дважды." })
  .refine(value => new Set(value.lines.flatMap(line => line.compensation ? [JSON.stringify(line.compensation)] : [])).size
  === value.lines.filter(line => line.compensation).length, { message: "Расход указан в счёте дважды." })
  .refine(value => value.lines.every(line => line.rate === undefined || line.vat === "domestic"), { message: "Ставка IVA — только у строки с IVA." })
  .refine(value => value.lines.every(line => line.compensationKind === undefined || line.compensation),
    { message: "Вид компенсации (suplido или затрата) — только у строки компенсации расхода." })
  .refine(value => !(value as { operationOn?: string | null; issuedOn?: string }).operationOn
    || (value as { operationOn: string }).operationOn <= (value as { issuedOn: string }).issuedOn,
  { message: "Дата операции позже даты выпуска: счёт на аванс в Ledger пока не выпускается." })
  .refine(value => value.lines.reduce((sum, line) => sum + BigInt(line.minor) + (line.vat === "domestic" ? BigInt(vatOf(line.minor, line.rate ?? "21")) : 0n), 0n)
    <= maxInvoiceMinor, { message: "Итог счёта не больше 999 999 999,99." });
/** What the owner enters for an invoice: lines and dates, never a number — Ledger gives it at issue (K1b). */
export const manualInvoiceFields = linesAgree(z.strictObject(invoiceFieldsShape));
export type ManualInvoiceFields = z.output<typeof manualInvoiceFields>;
/** The fields as stored: an invoice of K1 kept the number the owner typed. */
export const storedInvoiceFields = linesAgree(z.strictObject({ ...invoiceFieldsShape, number: invoiceNumber.optional() }));
export type StoredInvoiceFields = z.output<typeof storedInvoiceFields>;
/** A number of a series: the contract's code, the year and `n`. */
export const seriesNumber = z.strictObject({ code: seriesCode, year: z.int().min(1000).max(9999), n: z.int().min(1).max(999_999) });
export type SeriesNumber = z.output<typeof seriesNumber>;

/** A stored manual invoice: the owner's fields, the state and who wrote it. */
/** IVA of each line fixed at issue: the rate and the sum, or none (no Spanish IVA). */
export const lineVat = z.strictObject({ rate: vatRate.nullable(), vatMinor: z.string().regex(/^(0|[1-9][0-9]{0,10})$/) });
export type LineVat = z.output<typeof lineVat>;

const snapshotParty = z.strictObject({ name: z.string(), taxId: z.string().nullable(), address: z.string().nullable(), country: z.string().nullable() });
/**
 * The parties as the invoice was issued with them (K1 audit): what prints (issuer, recipient) and what the IVA forms
 * read of the client (country, NIF-IVA, kind). A later change of the registry never reaches an issued invoice.
 */
export const invoiceParties = z.strictObject({
  issuer: snapshotParty, recipient: snapshotParty,
  client: z.strictObject({ id: z.string(), name: z.string(), country: z.string().optional(), taxId: z.string().optional(),
    taxKind: z.enum(["es_business", "es_individual", "eu_business", "eu_individual", "non_eu_business"]).optional() }),
  /** How the client pays (K1 audit): the settlement account's IBAN and BIC and the due date by the contract's term. */
  payment: z.strictObject({ iban: z.string().optional(), bic: z.string().optional(), dueOn: z.iso.date().optional(),
    /** The bank of the settlement account, as «Банковские счета» names it (form 2 prints it); absent before. */
    bank: z.string().optional() }).optional(),
  /** The name under form 2's signature line: the signatory of the business's card at issue (absent — the business's name). */
  signer: z.string().optional(),
});
export type InvoiceParties = z.output<typeof invoiceParties>;

/** The client's IRPF retention on a professional's fee (RIRPF art. 95): 15 %, or 7 % in the first years. */
export const retentionRates = ["15", "7"] as const;
export const retentionRate = z.enum(retentionRates);
export const invoiceRetention = z.strictObject({ rate: retentionRate, minor: z.string().regex(/^(0|[1-9][0-9]{0,10})$/) });
export type InvoiceRetention = z.output<typeof invoiceRetention>;

/**
 * Why a rectifying invoice is issued (tax audit 21; RD 1619/2012 art. 15, LIVA art. 80 and 89) and its VeriFactu type
 * (Orden HAC/1177/2024): R1 — art. 80.Uno/Dos/Seis and an error founded in law, R2 — insolvency proceedings (80.Tres),
 * R3 — an uncollectible credit (80.Cuatro), R4 — the rest (an error in the invoice).
 */
export const rectificationGrounds = ["price_change", "return", "insolvency", "uncollectible", "error"] as const;
export const rectificationGround = z.enum(rectificationGrounds);
export type RectificationGround = z.output<typeof rectificationGround>;
export const rectificationTypes = { price_change: "R1", return: "R1", insolvency: "R2", uncollectible: "R3", error: "R4" } as const;
export const rectificationLaw: Record<RectificationGround, string> = {
  price_change: "art. 80.Dos Ley 37/1992", return: "art. 80.Dos Ley 37/1992", insolvency: "art. 80.Tres Ley 37/1992",
  uncollectible: "art. 80.Cuatro Ley 37/1992", error: "art. 89 Ley 37/1992",
};

/** The sum of the suplidos among the lines (tax audit 23). */
export function suplidosOf(lines: readonly Pick<InvoiceLine, "minor" | "compensationKind">[]) {
  return lines.reduce((sum, line) => sum + (line.compensationKind === "suplido" ? BigInt(line.minor) : 0n), 0n);
}

/** The retention of a base at a rate, rounded to the cent half away from zero (as IVA). */
export function retentionOf(baseMinor: string, rate: (typeof retentionRates)[number]) {
  return ((BigInt(baseMinor) * BigInt(rate) + 50n) / 100n).toString();
}

/**
 * The client as an invoice not issued by the new path carries it for IVA (review of the K1 audit, 2–3): fixed at
 * `billing.attach` (`issue`), at a MacTower import (`import`), or taken from the card at the update for an invoice that
 * existed before (`upgrade`) — the date says when.
 */
export const partySnapshot = z.strictObject({
  client: z.strictObject({ id: z.string(), name: z.string(), country: z.string().optional(), taxId: z.string().optional(),
    taxKind: z.enum(["es_business", "es_individual", "eu_business", "eu_individual", "non_eu_business"]).optional() }).nullable(),
  fixedOn: z.iso.date(), source: z.enum(["issue", "import", "upgrade"]),
});
export type PartySnapshot = z.output<typeof partySnapshot>;

export const manualInvoice = z.strictObject({
  id: z.uuid(), state: z.enum(["draft", "issued"]), revision: z.int().positive(), fields: storedInvoiceFields,
  /** The number Ledger gave at issue (K1b); absent on a draft and on an invoice of K1. */
  number: seriesNumber.optional(),
  createdAt: z.iso.datetime(), createdBy: id, issuedAt: z.iso.datetime().nullable(), issuedBy: id.nullable(),
  /** Set at issue, one per line; absent on a draft. */
  vat: z.array(lineVat).max(100).optional(),
  /** The parties at issue (K1 audit); absent on a draft and on an invoice issued before. */
  parties: invoiceParties.optional(),
  /** The client's IRPF retention fixed at issue by the contract's rate (tax audit 24); the client pays the rest. */
  retention: invoiceRetention.optional(),
  /** The invoice's type for the books and VeriFactu (K2): a full invoice, F1; fixed at issue. */
  type: z.literal("F1").optional(),
  /** The printed form fixed at issue (2 — the form of 08.12.2026); absent — the earlier form, printed as before. */
  printForm: z.literal(2).optional(),
}).refine(value => value.state === "draft" || value.vat?.length === value.fields.lines.length, { message: "У выпущенного счёта нет IVA строк." });
export type ManualInvoice = z.output<typeof manualInvoice>;

/** The voiding document: a separate record pointing at the invoice; the invoice itself stays as issued. */
export const invoiceVoid = z.strictObject({
  id: z.uuid(), invoiceId: z.uuid(), on: z.iso.date(), reason: text, recordedAt: z.iso.datetime(), recordedBy: id,
  /** The rectifying invoice's number in the contract's R series (K1b) and its signed sum: the whole total back. */
  number: seriesNumber.optional(), amountMinor: z.string().regex(/^-[1-9][0-9]{0,10}$/).optional(),
  /** The printed form fixed at issue (2 — the form of 08.12.2026); absent — the earlier form, printed as before. */
  printForm: z.literal(2).optional(),
});
export type InvoiceVoid = z.output<typeof invoiceVoid>;

/**
 * A rectifying invoice on a part of the sum (K1c): signed corrections of lines (their bases), never more than a line has
 * left; its number in the contract's R series; the invoice itself stays as issued.
 */
export const invoiceRectification = z.strictObject({
  id: z.uuid(), invoiceId: z.uuid(), on: z.iso.date(), reason: text, number: seriesNumber,
  lines: z.array(z.strictObject({ index: z.int().min(0).max(99), minor: z.string().regex(/^-[1-9][0-9]{0,10}$/) })).min(1).max(100),
  /** The signed sum with the lines' IVA: what the debt goes down by. */
  amountMinor: z.string().regex(/^-[1-9][0-9]{0,10}$/), recordedAt: z.iso.datetime(), recordedBy: id,
  /** The owner's ground (tax audit 21) and the type it gives; absent on a rectification made without one. */
  ground: rectificationGround.optional(), type: z.enum(["R1", "R2", "R3", "R4"]).optional(),
  /** Ledger rectifies by differences: the record states the change, not the replacing amounts (K2 books). */
  method: z.literal("differences").optional(),
  /** The printed form fixed at issue (2 — the form of 08.12.2026); absent — the earlier form, printed as before. */
  printForm: z.literal(2).optional(),
});
export type InvoiceRectification = z.output<typeof invoiceRectification>;

/** A contract's series (K1b): the code (fixed once an invoice is issued) and the last number used before Ledger by year. */
const byYear = z.record(z.string().regex(/^[0-9]{4}$/), z.int().min(0).max(999_999));
export const invoiceSeries = z.strictObject({
  contractId: id, code: seriesCode, lastBefore: byYear,
  /** The series' own counters (K1c): the last invoice number and the last rectifying number given, by year. */
  issued: byYear.optional(), rectified: byYear.optional(),
  token: z.hash("sha256"), recordedAt: z.iso.datetime(), recordedBy: id,
});
export type InvoiceSeries = z.output<typeof invoiceSeries>;

/** The kinds of documents at an invoice, numbered `<invoice>/<k>`. */
export const invoiceDocumentKinds = ["time_report", "act", "compensations", "receipt"] as const;
export const invoiceDocumentKind = z.enum(invoiceDocumentKinds);
/** A document at an invoice: written once with what its print shows; an unlinked payment's receipt gets `unlinked`. */
export const invoiceDocument = z.strictObject({
  id: z.uuid(), invoiceId: z.string().min(1).max(600), k: z.int().min(1).max(999_999), kind: invoiceDocumentKind, on: z.iso.date(),
  content: z.json(), recordedAt: z.iso.datetime(), recordedBy: id,
});
export type InvoiceDocument = z.output<typeof invoiceDocument>;

export const invoiceSources = ["issued", "imported", "manual"] as const;
export type InvoiceSource = typeof invoiceSources[number];

export const invoiceView = z.strictObject({
  id: z.string(), source: z.enum(invoiceSources), clientId: z.string().nullable(), contractId: z.string().nullable(),
  number: z.string(), year: z.int(), issuedOn: z.iso.date(),
  /** `period_end` — an invoice carried over without an issue date is dated the period's last day, as IVA counts it. */
  dated: z.enum(["issued", "period_end"]), period: z.string().nullable(), currency: z.string(), totalMinor: z.string(),
  /** The operation's date (devengo) when the invoice names one apart from its issue (tax audit 20). */
  operationOn: z.iso.date().optional(),
  state: z.enum(["draft", "issued", "void"]), voided: z.strictObject({ id: z.string(), on: z.iso.date(), reason: z.string(),
    /** The rectifying invoice: its number (`ACME/2026/R/1`) and signed sum. */
    reference: z.string().optional(), amountMinor: z.string().optional(),
    /** Voided by rectifying invoices on parts that took the whole total (K1c): the last of them stands for the void. */
    byRectifications: z.literal(true).optional() }).nullable(),
  /** The number as the owner reads it (`ACME/2026/7`) once the contract has a series code; absent on a draft. */
  reference: z.string().optional(),
  /**
   * A carried-over invoice of a year the contract's series had started, numbered above the confirmed start: it stays
   * the contract's document (debt, reconciliation) with its earlier number, outside the series (K1c).
   */
  outOfSeries: z.literal(true).optional(),
  /** Rectifying invoices on a part of the sum, beside the invoice (K1c). */
  rectifications: z.array(z.strictObject({ id: z.string(), reference: z.string(), on: z.iso.date(), reason: z.string(), amountMinor: z.string(),
    lines: z.array(z.strictObject({ index: z.int(), minor: z.string() })),
    ground: rectificationGround.optional(), type: z.enum(["R1", "R2", "R3", "R4"]).optional() })).optional(),
  /** The invoice's type (K2): F1 for an invoice issued with it. */
  type: z.literal("F1").optional(),
  /** When and how the client's parties were fixed for an invoice not issued by the new path (review of the K1 audit, 3). */
  partiesFixed: z.strictObject({ on: z.iso.date(), source: z.enum(["issue", "import", "upgrade"]) }).optional(),
  lines: z.array(z.strictObject({ kind: invoiceLineKind.optional(), description: z.string(), minor: z.string(), vat: invoiceVat,
    /** A line of the month's calculation: its month and version. */
    calculation: z.strictObject({ month: z.string(), version: z.int() }).optional(),
    /** A compensation line: the expense it bills (a draft keeps it when edited). */
    compensation: z.strictObject({ projectId: z.string(), expenseId: z.string() }).optional(),
    /** A compensation's kind (tax audit 23): a suplido out of the base, or a rebilled cost. */
    compensationKind: z.enum(["suplido", "rebilled"]).optional(),
    /** Spanish IVA of the line: the rate and the sum (fixed at issue; estimated on a draft). */
    rate: vatRate.nullable().optional(), vatMinor: z.string().optional(),
    /** Quantity and unit price without tax, when the line has them (line-quantity.ts). */
    quantity: lineQuantity.optional(), unitPrice: z.string().optional() })), note: z.string().nullable(),
  /** The base before IVA when the total holds Spanish IVA or a retention. */
  baseMinor: z.string().optional(),
  /** The client's IRPF retention (tax audit 24): `totalMinor` is what the client pays — base + IVA − retention. */
  retention: invoiceRetention.optional(),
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
    if (line.compensationKind === "suplido") return { rate: null, vatMinor: "0" };
    const rate = line.vat === "domestic" ? line.rate ?? "21" : line.vat === "client" && domesticClient ? "21" : null;
    return { rate, vatMinor: rate ? vatOf(line.minor, rate) : "0" };
  });
}

/** The last day of a `YYYY-MM` period. */
export function periodEnd(period: string) {
  const [year, month] = period.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/** A sum of minor units as text; zero is «0», never «-0» (the one place a signed sum is written). */
export const minorText = (value: bigint) => (value === 0n ? 0n : value).toString();

/**
 * Whether an invoice is rectified to zero (K1c): its rectifying invoices take its whole total. Such an invoice stands as
 * a voided one for every consumer — the month's state, the compensations, the documents, the invoice's state.
 */
export function correctedToZero(totalMinor: string, rectifications: readonly { amountMinor: string }[]) {
  return rectifications.length > 0 && BigInt(totalMinor) + rectifications.reduce((sum, row) => sum + BigInt(row.amountMinor), 0n) === 0n;
}

/** The view of a manual invoice; `voided` comes from its voiding document; `domesticClient` — a Spanish client. */
export function manualView(invoice: ManualInvoice, voided: InvoiceVoid | null, files: number, domesticClient = false,
  code: string | null = null, rectifications: readonly InvoiceRectification[] = []): InvoiceView {
  const { fields } = invoice;
  const number = invoice.number ? String(invoice.number.n) : fields.number ?? "";
  // Only a number the series gave reads in its format; a number of K1 typed by the owner stays as typed (K1c).
  void code;
  const reference = invoice.number ? formatInvoiceNumber(invoice.number) : undefined;
  const vat = lineVatOf(invoice, domesticClient);
  // Suplidos (tax audit 23) are out of the base: the client pays them as they were, with no IVA and no retention.
  const suplidos = suplidosOf(fields.lines);
  const base = BigInt(invoiceTotal(fields.lines)) - suplidos;
  const iva = vat.reduce((sum, line) => sum + BigInt(line.vatMinor), 0n);
  const last = !voided && invoice.state === "issued" && correctedToZero((base + iva + suplidos).toString(), rectifications) ? rectifications.at(-1)! : null;
  return {
    id: `manual:${invoice.id}`, source: "manual", clientId: fields.clientId, contractId: fields.contractId, number,
    ...reference ? { reference } : {},
    year: Number(fields.issuedOn.slice(0, 4)), issuedOn: fields.issuedOn, dated: "issued", period: fields.period, currency: fields.currency,
    ...fields.operationOn ? { operationOn: fields.operationOn } : {},
    totalMinor: (base + iva + suplidos - BigInt(invoice.retention?.minor ?? "0")).toString(), state: voided || last ? "void" : invoice.state,
    voided: voided ? { id: voided.id, on: voided.on, reason: voided.reason,
      ...voided.number ? { reference: formatInvoiceNumber({ ...voided.number, rectification: true }) } : {},
      ...voided.amountMinor ? { amountMinor: voided.amountMinor } : {} }
      : last ? { id: last.id, on: last.on, reason: last.reason, reference: formatInvoiceNumber({ ...last.number, rectification: true }),
        amountMinor: last.amountMinor, byRectifications: true } : null,
    lines: fields.lines.map((line, index) => ({ kind: lineKindOf(line), description: line.description, minor: line.minor, vat: line.vat,
      ...line.calculation ? { calculation: line.calculation } : {},
      ...line.compensation ? { compensation: line.compensation } : {},
      ...line.compensationKind ? { compensationKind: line.compensationKind } : {},
      ...line.quantity ? { quantity: line.quantity } : {}, ...line.unitPrice !== undefined ? { unitPrice: line.unitPrice } : {},
      ...vat[index].rate ? { rate: vat[index].rate, vatMinor: vat[index].vatMinor } : {} })),
    note: fields.note || null, files, revision: invoice.revision, ...iva || invoice.retention ? { baseMinor: base.toString() } : {},
    ...invoice.retention ? { retention: invoice.retention } : {},
    ...rectifications.length ? { rectifications: rectifications.map(row => ({ id: row.id, reference: formatInvoiceNumber({ ...row.number, rectification: true }),
      on: row.on, reason: row.reason, amountMinor: row.amountMinor, lines: row.lines,
      ...row.ground ? { ground: row.ground } : {}, ...row.type ? { type: row.type } : {} })) } : {},
    ...invoice.type ? { type: invoice.type } : {},
  };
}

/**
 * The sales a manual invoice gives to IVA, one per line (the quota is per line, as on the invoice): a line with Spanish
 * IVA is `domestic` at its rate and quota; others keep their regime.
 */
export function vatSalesOf(invoice: Pick<ManualInvoice, "fields" | "vat">, domesticClient: boolean) {
  const vat = lineVatOf(invoice, domesticClient);
  // A suplido is the client's money, not the owner's operation (tax audit 23): no sale in 303 or 349.
  return invoice.fields.lines.flatMap((line, index) => line.compensationKind === "suplido" ? [] : [{ index, vat: vat[index].rate ? "domestic" as const : line.vat,
    minor: line.minor, rate: vat[index].rate, vatMinor: vat[index].vatMinor }]);
}

/** What a rectification of lines (their signed bases) takes off with the IVA fixed at issue; each line keeps ≥ 0. */
export function rectificationAmount(invoice: Pick<ManualInvoice, "fields" | "vat">, earlier: readonly { index: number; minor: string }[],
  lines: readonly { index: number; minor: string }[], domesticClient: boolean) {
  const vat = lineVatOf(invoice, domesticClient);
  let amount = 0n;
  for (const index of [...new Set(lines.map(line => line.index))]) {
    const source = invoice.fields.lines[index];
    if (!source) return null;
    const before = BigInt(source.minor) + earlier.filter(row => row.index === index).reduce((sum, row) => sum + BigInt(row.minor), 0n);
    const change = lines.filter(row => row.index === index).reduce((sum, row) => sum + BigInt(row.minor), 0n);
    const after = before + change;
    if (after < 0n) return null;
    // The IVA of a correction is the difference of the line's accumulated quotas before and after it (K1 audit): the
    // last part closes what the first rounding left, never more than the quota issued.
    amount += change + BigInt(lineQuota(source.minor, vat[index], after)) - BigInt(lineQuota(source.minor, vat[index], before));
  }
  return amount.toString();
}

/** The IVA of a line at a base: the quota fixed at issue for its whole base, otherwise the rate's quota of the base. */
export function lineQuota(issuedMinor: string, vat: LineVat, base: bigint) {
  if (!vat.rate) return "0";
  return base === BigInt(issuedMinor) ? vat.vatMinor : vatOf(base.toString(), vat.rate);
}
