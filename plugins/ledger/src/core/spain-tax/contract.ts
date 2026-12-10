// Wire contract of «Налоги Испании»: IVA 303 of a quarter from Ledger's data, 349, the owner's classification of
// suppliers and the reconciliation with what was filed. Every figure is an estimate waiting for the gestoría (PBA).
import { saleRate } from "./sale-rate.ts";
import { territories } from "./clients.ts";
import { z } from "zod";
import { needsReview } from "../cashflow/contract.ts";
import { invoiceDecision, invoiceRegime } from "./invoices.ts";
import { supplierDecision, supplierPlace } from "./suppliers.ts";

const signedMinor = z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/u);
const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/u);
const day = z.iso.date();
const year = z.int().min(2000).max(2100);
const quarter = z.int().min(1).max(4);

/** How a row counts: sales by the client, purchases by the supplier. */
export const vatTreatment = z.enum([
  "domestic", "eu_b2b", "non_eu", "unknown_client",
  "eu_services", "isp", "es_vat", "eu_charged", "no_invoice", "missing_vat", "unclassified", "foreign_currency",
]);
/** Where a purchase's regime comes from: the owner's word on the invoice, a hint from the expense, the supplier's place. */
export const vatBasis = z.enum(["invoice", "invoice_hint", "supplier", "none"]);
export type VatBasis = z.output<typeof vatBasis>;
export type VatTreatment = z.output<typeof vatTreatment>;

export const vatRow = z.strictObject({
  kind: z.enum(["sale", "purchase"]), id: z.string(),
  /** The bank account of a debit; `null` for an invoice. */
  account: z.string().nullable(), date: day, title: z.string(),
  /** The supplier key of a debit; the client id of a sale. */
  key: z.string().nullable(), treatment: vatTreatment, basis: vatBasis,
  /** The Ledger expense behind a debit and its invoice reference. */
  expense: z.strictObject({ projectId: z.string(), expenseId: z.string() }).nullable(), reference: z.string().nullable(),
  /** Negative for a supplier's refund: it lowers the base and the deduction of its quarter. */
  baseMinor: signedMinor, outputMinor: signedMinor, deductibleMinor: signedMinor,
  boxes: z.string().array(), country: z.string().nullable(), vatNumber: z.string().nullable(), note: z.string().nullable(),
  /** A voided sale of a filed earlier quarter: 303 lowers this quarter, 349 rectifies that one (base declared there). */
  rectifies: z.strictObject({ year: z.int(), quarter: z.int().min(1).max(4), declaredMinor: unsignedMinor }).optional(),
  /** Counts in this model only: a voided sale placed apart for 303 and 349 when only one of them was filed. */
  form: z.enum(["303", "349"]).optional(),
  /**
   * An operation of a filed 349's period that its list does not hold (review 4 of the K1 audit): no line of this
   * quarter's 349 but a complementaria of that period (RIVA arts. 78–81, Orden EHA/769/2010).
   */
  late: z.strictObject({ year: z.int(), quarter: z.int().min(1).max(4) }).optional(),
  /**
   * A sale a filed 303 of that period did not hold at all (review 5): no casilla of this quarter — its output IVA is
   * corrected by an autoliquidación of its own period (LGT art. 122, LIVA art. 89.Cinco). `date` — its own date.
   */
  late303: z.strictObject({ year: z.int(), quarter: z.int().min(1).max(4), date: day }).optional(),
});
export type VatRow = z.output<typeof vatRow>;

export const vatBox = z.strictObject({ box: z.string(), label: z.string(), minor: signedMinor.nullable(), text: z.string().nullable() });
export type VatBox = z.output<typeof vatBox>;

export const form349Row = z.strictObject({
  key: z.enum(["S", "I"]), country: z.string(), vatNumber: z.string().nullable(), name: z.string(), baseMinor: unsignedMinor,
});
/** «Rectificaciones»: the period of the declaration corrected, the base declared there and the base as it is now. */
export const form349Rectification = z.strictObject({
  key: z.enum(["S", "I"]), country: z.string(), vatNumber: z.string().nullable(), name: z.string(), year: z.int(), period: z.string(),
  declaredMinor: unsignedMinor, correctedMinor: unsignedMinor,
});
/** Operations a filed 349 did not hold: filed by a complementaria of their own period, never summed in this quarter. */
export const form349Complementary = z.strictObject({
  key: z.enum(["S", "I"]), country: z.string(), vatNumber: z.string().nullable(), name: z.string(), year: z.int(), period: z.string(),
  baseMinor: signedMinor,
});
export const form349 = z.strictObject({ needed: z.boolean(), rows: form349Row.array(), rectifications: form349Rectification.array().optional(),
  complementary: form349Complementary.array().optional(), notes: z.string().array() });
export type Form349 = z.output<typeof form349>;

export const vatQuarterView = z.strictObject({
  year, quarter, from: day, through: day, dueOn: day.nullable(),
  rows: vatRow.array(), boxes: vatBox.array(), form349,
  carry: z.strictObject({ inMinor: unsignedMinor, note: z.string() }),
  /** Casilla 71; `null` when the year has no rules. */
  resultMinor: signedMinor.nullable(),
  /** Every supplier classified, every client with an IVA treatment, every debit in EUR. */
  complete: z.boolean(), unclassified: z.int().nonnegative(),
  issues: z.string().array(), assumptions: z.string().array(), review: needsReview,
  /** The tax residence the quarter is counted under (slice C sets it). */
  residence: z.strictObject({ country: z.enum(["ES", "RU"]), source: z.string() }),
  /**
   * A filed 303 keeps the figures it was filed with; what appeared or changed later for its quarter is listed here, never
   * applied (a correction in a later period or a complementaria is the owner's decision). Absent — the quarter is not filed.
   */
  afterFiling: z.strictObject({
    filedAt: z.iso.datetime(),
    /** How the figures were fixed: at the declaration's entry in the archive, at its result's entry, or at the update to
     * this version for a quarter filed before (then they are the data of that day, not of the filing). */
    basis: z.enum(["declaration", "result", "migration"]),
    /** The filed result the owner entered (casilla 71); `null` — not entered. */
    filedResultMinor: signedMinor.nullable(),
    rows: z.strictObject({ kind: z.enum(["sale", "purchase"]), id: z.string(), date: day, title: z.string(), baseMinor: signedMinor,
      vatMinor: signedMinor }).array(),
    baseMinor: signedMinor, vatMinor: signedMinor, note: z.string(),
    /** The list is provisional (the declaration is in the AEAT archive, the filing not recorded): what is listed here is
     * held — counted in no period until the owner records the filing. */
    unconfirmed: z.literal(true).optional(),
  }).optional(),
  /** Sales of filed earlier periods their 303 did not hold (review 5): shown here, counted in no casilla of this quarter. */
  complementary: z.strictObject({ kind: z.literal("sale"), id: z.string(), date: day, title: z.string(), reference: z.string().nullable(),
    year: z.int(), quarter: z.int().min(1).max(4), baseMinor: signedMinor, vatMinor: signedMinor }).array().optional(),
  /** Rectificativas (complementarias) recorded filed for this quarter (review 7): what the owner may correct. */
  amendments: z.strictObject({ model: z.enum(["303", "349"]), n: z.int(), filedOn: day, resultMinor: signedMinor.nullable(), documents: z.int() }).array().optional(),
  /** The models whose declaration of this quarter is in the AEAT archive and counted by a provisional list (review 4):
   *  the owner is asked to record the filing. Absent — none. */
  unconfirmed: z.enum(["303", "349"]).array().optional(),
  /** K2b, stage 2: where the quarter's amounts come from — the record books (a quarter without a filed 303) or the
   *  calculation (`filed` — the 303 is filed or held by a list, its composition as fixed; `outside` — the books not given). */
  source: z.enum(["books", "calculation"]).optional(),
  sourceReason: z.enum(["filed", "outside"]).nullable().optional(),
  /** Rows that keep the calculation's amounts while the quarter reads the books: `hint` — the regime from the calculation's
   *  hint (the books do not count an unconfirmed regime); `foreign_currency` — no amount in EUR; `apart` — counted for 349
   *  only or for an earlier filed 303. */
  calculationRows: z.strictObject({ key: z.string(), reason: z.enum(["hint", "foreign_currency", "apart"]) }).array().optional(),
  /** Parts of a quarter reading the books that the calculation still counts on its own: `form349_placement` — 349 by its own
   *  filings' placement; `monthly349` — the warning of a monthly 349; `held` — what provisional lists hold for this quarter.
   *  (The plan of a filing lists the calculation's documents too.) */
  calculationParts: z.enum(["form349_placement", "monthly349", "held"]).array().optional(),
});
export type VatQuarterView = z.output<typeof vatQuarterView>;

export const supplierView = z.strictObject({
  key: z.string(), title: z.string(), count: z.int().nonnegative(), totalMinor: unsignedMinor, lastDate: day,
  decision: supplierDecision.nullable(),
  hint: z.strictObject({ place: supplierPlace, country: z.string().nullable(), reason: z.string() }).nullable(),
});
export type SupplierView = z.output<typeof supplierView>;

export const invoiceView = z.strictObject({
  projectId: z.string(), expenseId: z.string(), supplier: z.string(), date: day, currency: z.string(), minor: unsignedMinor,
  /** The EUR debit linked to the expense, if any: the base of a reverse charge. */
  debitMinor: unsignedMinor.nullable(),
  /** The invoice's IVA as the expense holds it, with the facts of its deduction when entered: the day it was received and the
   *  share of business use (small slice 3: an expense with them failed this view). */
  vat: z.strictObject({ baseMinor: unsignedMinor, rate: z.string(), vatMinor: unsignedMinor, receivedOn: z.iso.date().optional(),
    businessPercent: z.int().min(0).max(100).optional() }).nullable(),
  originals: z.string().array(), decision: invoiceDecision.nullable(),
  hint: z.strictObject({ regime: invoiceRegime.nullable(), country: z.string().nullable(), reason: z.string() }),
});
export type InvoiceView = z.output<typeof invoiceView>;

export const filedInput = z.strictObject({
  declarationId: z.string().min(1).max(256),
  /** Casilla 71 of a 303 (negative — a compensar or devolución) or the result of a 130. */
  resultMinor: signedMinor,
  /** Casilla 87 of a 303: earlier credit still pending after it. */
  pendingMinor: unsignedMinor,
  /**
   * What the filed 303 chose for its result: to pay, a compensar, a refund asked for (art. 99.Cinco LIVA: then never
   * compensated), or zero. Absent — not entered: a negative result is carried as before, with a warning.
   */
  outcome: z.enum(["pay", "compensate", "refund", "zero"]).optional(),
});
export type FiledInput = z.output<typeof filedInput>;

export const reconcileRow = z.strictObject({
  quarter, model: z.enum(["303", "130"]),
  /** The filed declaration of the archive; `null` when none. */
  declarationId: z.string().nullable(),
  ledgerMinor: signedMinor.nullable(), filedMinor: signedMinor.nullable(),
  /** Ledger − filed; `null` when either is unknown. */
  differenceMinor: signedMinor.nullable(),
  filedSource: z.string(), reasons: z.string().array(),
});
export type ReconcileRow = z.output<typeof reconcileRow>;
export const reconcileView = z.strictObject({ year, rows: reconcileRow.array(), notes: z.string().array(), review: needsReview });
export type ReconcileView = z.output<typeof reconcileView>;

/**
 * Recording a filing of 303 or 349 (review 3 of the K1 audit): the day on the form (`null` — not known) and, by its
 * preview, the documents of the quarter — before that day «вошло», after it «не вошло», on it (or every one after the
 * quarter when the day is not known) chosen by the owner one by one.
 */
const filingModel = z.enum(["303", "349"]);
const filingDocument = z.strictObject({ key: z.string(), date: z.iso.date(), title: z.string(), baseMinor: z.string(), vatMinor: z.string() });
export const filingPreview = z.strictObject({ model: filingModel, year: z.int(), quarter: z.int().min(1).max(4), filedOn: z.iso.date().nullable(),
  included: filingDocument.array(), excluded: filingDocument.array(), choose: filingDocument.array(), token: z.hash("sha256"),
  /** The provisional list this record replaces (the declaration in the archive, review 4): its document's day. */
  provisional: z.strictObject({ documentOn: z.iso.date().nullable() }).nullable() });
export type FilingPreview = z.output<typeof filingPreview>;
const amendmentPeriod = z.strictObject({ model: filingModel, year: z.int().min(2000).max(2100), quarter: z.int().min(1).max(4) });
export const amendmentPreview = z.strictObject({ model: filingModel, year: z.int(), quarter: z.int(), documents: filingDocument.array(),
  quotaMinor: signedMinor, token: z.hash("sha256") });
export type AmendmentPreview = z.output<typeof amendmentPreview>;
const amendmentValues = z.strictObject({ filedOn: z.iso.date(), resultMinor: signedMinor.nullable() });
const amendmentFixInput = amendmentPeriod.extend({ n: z.int().min(1).max(99), filedOn: z.iso.date(), resultMinor: signedMinor.nullable() });
const filingInput = z.strictObject({ model: filingModel, year: z.int().min(2000).max(2100), quarter: z.int().min(1).max(4), filedOn: z.iso.date().nullable() });

/** The ECB's official reference rates kept as history: each currency of the data — the span asked, the quotes kept. */
export const ecbRatesView = z.strictObject({
  source: z.string(), loadedToday: z.boolean(),
  currencies: z.strictObject({ currency: z.string(), from: z.iso.date().nullable(), through: z.iso.date().nullable(), days: z.int().min(0),
    first: z.iso.date().nullable(), last: z.iso.date().nullable(),
    /** Runs without a quote longer than the ECB has (review 1): asked again by the next run. */
    gaps: z.strictObject({ from: z.iso.date(), until: z.iso.date() }).array(),
    /** The currency's own error in the latest run. */
    error: z.string().nullable(),
    /** The ECB has no series for it (404 or nothing ever): asked once a day (review 2). */
    unpublished: z.boolean() }).array(),
  last: z.strictObject({ trigger: z.enum(["auto", "button"]), startedAt: z.iso.datetime(), finishedAt: z.iso.datetime(), received: z.int().min(0),
    left: z.int().min(0), error: z.string().nullable() }).nullable(),
});
export type EcbRatesView = z.output<typeof ecbRatesView>;

export const spainTaxRpcSchemas = {
  "spainTax.quarter": { input: z.strictObject({ year, quarter }), output: vatQuarterView },
  "spainTax.suppliers": { input: z.strictObject({ year }), output: z.strictObject({ year, rows: supplierView.array() }) },
  /** The owner's word on a supplier; a repeat of the same word changes nothing. */
  "spainTax.classify": { input: supplierDecision, output: z.strictObject({ decision: supplierDecision, changed: z.boolean() }) },
  "spainTax.invoices": { input: z.strictObject({ year }), output: z.strictObject({ year, rows: invoiceView.array() }) },
  /** The owner's word on an invoice's IVA regime; a repeat changes nothing. */
  "spainTax.classifyInvoice": { input: invoiceDecision, output: z.strictObject({ decision: invoiceDecision, changed: z.boolean() }) },
  /** The owner's rate of an invoice in another currency at its devengo day (fx income, slice 3). */
  "spainTax.setSaleRate": { input: saleRate, output: z.strictObject({ rate: saleRate, changed: z.boolean() }) },
  "spainTax.saleRates": { input: z.strictObject({}), output: saleRate.array() },
  /** Item 7 of the tax audit (review of report C): the owner's mark of a business client outside the territory of IVA. */
  "spainTax.setClientTerritory": { input: z.strictObject({ clientId: z.string().min(1).max(256), territory: z.enum(territories).nullable() }),
    output: z.strictObject({ changed: z.boolean() }) },
  /** The mark and, without it, the address's hint («проверьте территорию в карточке клиента»). A read. */
  "spainTax.clientTerritory": { input: z.strictObject({ clientId: z.string().min(1).max(256) }),
    output: z.strictObject({ clientId: z.string(), territory: z.enum(territories).nullable(), hint: z.string().nullable() }) },
  /** Small slice 15: invoices without a rate that wait for the ECB's official one, or that Ledger left alone, and why. A read. */
  "spainTax.autoRateNotes": { input: z.strictObject({}), output: z.strictObject({ invoiceId: z.string(), note: z.string() }).array() },
  /** The ECB's reference rate offered for the invoice's operation day (the owner's «Предложить курс ЕЦБ»): asks the network
   *  only when the day's quote is not kept yet; fills the form, writes nothing into the invoice. `euroMinor` — its sum in EUR. */
  "spainTax.proposeSaleRate": { input: z.strictObject({ invoiceId: z.string().min(1).max(600) }),
    output: z.strictObject({ rate: z.string(), direction: z.literal("units_per_eur"), on: z.iso.date(), source: z.string(), note: z.string(),
      euroMinor: z.string() }) },
  /** The ECB's official history Ledger keeps (rates history slice): by currency, and the latest run of the step. */
  "spainTax.ecbRates": { input: z.strictObject({}), output: ecbRatesView },
  /** The owner's «Обновить»: the same step as the start's and the schedule's, now, even when the day is loaded. */
  "spainTax.refreshEcbRates": { input: z.strictObject({}), output: ecbRatesView },
  /** The result of a filed 303 or 130 of the AEAT archive, which keeps only its payments. */
  "spainTax.recordFiled": { input: filedInput, output: z.strictObject({ filed: filedInput, changed: z.boolean() }) },
  "spainTax.reconcile": { input: z.strictObject({ year }), output: reconcileView },
  "spainTax.previewFiling": { input: filingInput, output: filingPreview },
  /** Written once per model and quarter; `choices` — the owner's word on every document of `choose`. */
  "spainTax.recordFiling": { input: filingInput.extend({ choices: z.record(z.string(), z.enum(["in", "out"])), confirmation: z.hash("sha256") }),
    output: z.strictObject({ model: filingModel, year: z.int(), quarter: z.int(), documents: z.int() }) },
  /** What a rectificativa of 303 (a complementaria of 349) of a filed period files: the documents its list lacks (review 6). */
  "spainTax.previewAmendment": { input: amendmentPeriod, output: amendmentPreview },
  /** Records it filed (day, result of 303); the same token again changes nothing. */
  /** The correction of a recorded rectificativa's day and result (review 7): before, after and a token. */
  "spainTax.previewAmendmentFix": { input: amendmentFixInput, output: z.strictObject({ model: filingModel, year: z.int(), quarter: z.int(), n: z.int(),
    before: amendmentValues, after: amendmentValues, token: z.hash("sha256"), unchanged: z.boolean(),
    /** What the correction undoes beside the figures (review 8: the owner's word on a payment of an obligation that goes). */
    warning: z.string().nullable() }) },
  "spainTax.fixAmendment": { input: amendmentFixInput.extend({ confirmation: z.hash("sha256") }),
    output: z.strictObject({ model: filingModel, year: z.int(), quarter: z.int(), n: z.int(), changed: z.boolean() }) },
  "spainTax.recordAmendment": { input: amendmentPeriod.extend({ filedOn: z.iso.date(), resultMinor: signedMinor.nullable(), confirmation: z.hash("sha256") }),
    output: z.strictObject({ model: filingModel, year: z.int(), quarter: z.int(), n: z.int(), documents: z.int(), changed: z.boolean() }) },
} as const;
