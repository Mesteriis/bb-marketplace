// Wire contract of «Кешфлоу» on «Обзор»: the owner's money by region, the envelopes and the year's tax target.
// Spain and Russia never add up and nothing is converted: every sum carries its own currency.
import { z } from "zod";

const signedMinor = z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/u);
const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/u);
const day = z.iso.date();
/** Every tax figure is an estimate until the gestoría (PBA) confirms the regime. */
export const needsReview = z.literal("needs_review");
/** Where the envelope's figure comes from: a section the screen opens. */
export const cashflowTarget = z.enum(["accounts", "subscriptions", "personal", "expenses", "tax"]);
export type CashflowTarget = z.output<typeof cashflowTarget>;

export const balanceLine = z.strictObject({
  account: z.string(), title: z.string(), currency: z.string(),
  /** `null` — no statement yet («нет данных»), never 0. A credit card's debt is negative. */
  minor: signedMinor.nullable(), on: day.nullable(),
  /** Older than seven days on today. */
  stale: z.boolean(), debt: z.boolean(),
});
export type BalanceLine = z.output<typeof balanceLine>;
/** One currency of one region; `partial` — an account of it has no balance. */
export const currencyTotal = z.strictObject({ currency: z.string(), minor: signedMinor, partial: z.boolean() });

export const envelopeLine = z.strictObject({ label: z.string(), minor: signedMinor.nullable() });
export const envelope = z.strictObject({
  id: z.enum(["accounts", "taxes", "social", "subscriptions", "reimbursable", "credit", "free"]),
  title: z.string(), currency: z.string(),
  /** `null` — nothing to count from («нет данных»). */
  minor: signedMinor.nullable(),
  note: z.string(), lines: envelopeLine.array(), target: cashflowTarget.nullable(),
  review: needsReview.nullable(),
  /** An expected receipt (+), shown beside the free money, never added to it. */
  incoming: z.boolean(),
});
export type Envelope = z.output<typeof envelope>;

export const regionCash = z.strictObject({
  region: z.enum(["ES", "RU"]), title: z.string(), currency: z.string(),
  lines: balanceLine.array(), totals: currencyTotal.array(), envelopes: envelope.array(),
  /** One line under the envelopes, e.g. why Russia has no taxes. */
  note: z.string().nullable(),
});
export type RegionCash = z.output<typeof regionCash>;

const sourceRow = z.strictObject({
  account: z.string(), accountTitle: z.string(), id: z.string(), date: day, description: z.string(), minor: unsignedMinor,
});
export const expenseReason = z.enum(["expense", "subscription", "business"]);
const sourceList = <T extends z.ZodType>(row: T) => z.strictObject({
  /** All the rows counted; `rows` holds the latest 50. */
  count: z.int().nonnegative(), rows: row.array(),
});
export const taxPaymentRow = z.strictObject({
  kind: z.enum(["archive", "bank"]), id: z.string(), date: day, minor: unsignedMinor,
  /** «Modelo 130» for an archive payment; the statement text for a bank one. */
  label: z.string(),
  /** The AEAT deadline a bank payment is put against. */
  deadline: day.nullable(),
});

export const taxTarget = z.strictObject({
  review: needsReview, year: z.int(),
  /** `estimated` — the year's rules are known; otherwise the advance is not counted. */
  status: z.enum(["estimated", "unsupported"]),
  /** The IRPF regime the figures follow and where it comes from (a tax planning profile or the default). */
  regime: z.strictObject({
    method: z.enum(["normal", "simplified"]), startsOn: day.nullable(), source: z.string(), confirmed: z.boolean(),
  }),
  incomeMinor: unsignedMinor, expensesMinor: unsignedMinor, netMinor: signedMinor,
  /** Gastos de difícil justificación of the simplified method (`tax-forecast`); `null` under the normal one. */
  allowanceMinor: unsignedMinor.nullable(),
  /** 20 % of the net year to date (model 130, cumulative). */
  advanceMinor: unsignedMinor.nullable(),
  paidMinor: unsignedMinor, paidKnown: z.boolean(),
  /** Bank «Pago de impuestos» counted: which form they paid is unknown without the declaration. */
  splitUnknown: z.boolean(),
  dueMinor: unsignedMinor.nullable(),
  /** The current quarter of model 130 and its deadline, from the AEAT calendar of `tax-forecast`. */
  quarter: z.strictObject({
    form: z.string(), from: day, through: day, dueOn: day, certainty: z.enum(["published", "statutory"]),
  }).nullable(),
  assumptions: z.string().array(), notes: z.string().array(),
  sources: z.strictObject({
    income: sourceList(sourceRow),
    expenses: sourceList(sourceRow.extend({ reason: expenseReason })),
    payments: sourceList(taxPaymentRow),
  }),
});
export type TaxTarget = z.output<typeof taxTarget>;

export const setAside = z.strictObject({
  neededMinor: unsignedMinor, reservedMinor: unsignedMinor, monthlyMinor: unsignedMinor,
  /** Months left to the deadline: this one and the deadline's own. */
  months: z.int().positive(), dueOn: day, review: needsReview,
});

export const cashflowViewSchema = z.strictObject({
  today: day, spain: regionCash, russia: regionCash, taxTarget,
  /** «Отложить в этом месяце»; `null` when the next advance has no deadline. */
  setAside: setAside.nullable(),
});
export type CashflowView = z.output<typeof cashflowViewSchema>;

export const cashflowRpcSchemas = {
  "cashflow.view": { input: z.strictObject({}), output: cashflowViewSchema },
};
