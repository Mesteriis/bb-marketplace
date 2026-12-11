// Wire contract of «Кешфлоу» on «Обзор»: the owner's money by region, the envelopes and the year's tax target.
// Spain and Russia never add up and nothing is converted: every sum carries its own currency.
import { z } from "zod";

const signedMinor = z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/u);
const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/u);
const day = z.iso.date();
/** Every tax figure is an estimate until the gestoría confirms the regime. */
export const needsReview = z.literal("needs_review");
/** Where the envelope's figure comes from: a section the screen opens. */
export const cashflowTarget = z.enum(["accounts", "subscriptions", "personal", "expenses", "tax", "invoices"]);
export type CashflowTarget = z.output<typeof cashflowTarget>;

export const balanceLine = z.strictObject({
  account: z.string(), title: z.string(), currency: z.string(),
  /** `null` — no statement yet («нет данных»), never 0. A credit card's debt is negative. */
  minor: signedMinor.nullable(), on: day.nullable(),
  /** Older than seven days on today: the statement's day, or the last sync's on an account bound to ZenMoney. */
  stale: z.boolean(), debt: z.boolean(),
  /** Where the balance comes from (`core/accounts/current.ts`); `null` — a stored row as it is (a wallet's count). */
  origin: z.strictObject({ kind: z.enum(["statement", "zenmoney"]), statementOn: day.nullable(), count: z.int().nonnegative(),
    diffMinor: signedMinor.nullable(), bound: z.boolean() }).nullable(),
});
export type BalanceLine = z.output<typeof balanceLine>;
/** One currency of one region; `partial` — an account of it has no balance. */
export const currencyTotal = z.strictObject({ currency: z.string(), minor: signedMinor, partial: z.boolean() });

export const envelopeLine = z.strictObject({ label: z.string(), minor: signedMinor.nullable() });
export const envelope = z.strictObject({
  id: z.enum(["accounts", "taxes", "social", "subscriptions", "reimbursable", "receivable", "credit", "free"]),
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
/** `asset` — depreciation of a fixed asset to the day (slice B). */
export const expenseReason = z.enum(["expense", "subscription", "business", "asset", "bank_fee"]);
const sourceList = <T extends z.ZodType>(row: T) => z.strictObject({
  /** All the rows counted; `rows` holds the latest 50. */
  count: z.int().nonnegative(), rows: row.array(),
});
export const taxPaymentRow = z.strictObject({
  /** `archive` — a model 130 payment of the AEAT archive; `bank` — a «Pago de impuestos» the one distribution of tax
   * payments (or the owner) tied to a 130; `other` — tied to no 130 (renta, 303, a candidate waiting for the owner). */
  kind: z.enum(["archive", "bank", "other"]), id: z.string(), date: day, minor: unsignedMinor,
  /** «Modelo 130» for an archive payment; the statement text for a bank one. */
  label: z.string(),
  /** The quarter of model 130 it paid and that quarter's deadline. */
  quarter: z.int().min(1).max(4).nullable(), deadline: day.nullable(),
});
/** One quarter of model 130 of the target year. */
export const quarterState = z.strictObject({
  quarter: z.int().min(1).max(4), from: day, through: day, opensOn: day, dueOn: day,
  /** Ledger's own estimate of the quarter's advance; `filedMinor` — what the filed 130 of the archive carries. */
  estimateMinor: unsignedMinor.nullable(), filedMinor: unsignedMinor.nullable(),
  /** This quarter's own advance (cumulative 20 % less the earlier quarters'); `null` when it cannot be counted. */
  accruedMinor: unsignedMinor.nullable(), paidMinor: unsignedMinor,
  /** Left to pay once everything paid this year covers the quarters in order. */
  unpaidMinor: unsignedMinor.nullable(),
  /** `before_start` — ended before the activity began; `nothing` — nothing accrued; `accruing` — the current one;
   * `review` — «требует сверки»: a tax payment may have paid it but cannot be told for sure (kept, neither paid nor a debt). */
  state: z.enum(["before_start", "nothing", "accruing", "due", "overdue", "paid", "review", "upcoming"]),
});
export type QuarterState = z.output<typeof quarterState>;

export const taxTarget = z.strictObject({
  review: needsReview, year: z.int(),
  /** K2b: where income, costs and depreciation come from — the record books (by cash, an open year) or the calculation's own
   * selection (devengo, a closed year). */
  source: z.enum(["books", "calculation"]),
  /** Why the calculation, not the books: `accrual` — the year by devengo; `closed` — the year closed, its figures as fixed;
   *  `outside` — the books do not count this year. `null` — the books. */
  sourceReason: z.enum(["accrual", "closed", "outside"]).nullable(),
  /** `estimated` — counted; `needs_data` — a figure the rules need is missing; `unsupported` — no rules for the year. */
  status: z.enum(["estimated", "needs_data", "unsupported"]),
  /** The IRPF regime the figures follow and where it comes from (a tax planning profile or the default). */
  regime: z.strictObject({
    method: z.enum(["normal", "simplified"]), startsOn: day.nullable(), source: z.string(), confirmed: z.boolean(),
  }),
  // Signed (small slice 6): a year of a negative correction alone has a negative income — shown as it is.
  incomeMinor: signedMinor, expensesMinor: signedMinor, netMinor: signedMinor,
  /** Gastos de difícil justificación of the simplified method (`tax-forecast`); `null` under the normal one. */
  allowanceMinor: unsignedMinor.nullable(),
  /** 20 % of the net year to date (model 130, cumulative). */
  advanceMinor: unsignedMinor.nullable(),
  paidMinor: unsignedMinor, paidKnown: z.boolean(),
  /** Tax payments not put against an accrued 130 (renta, 303…): shown apart, not in `paidMinor`. */
  otherPaidMinor: unsignedMinor,
  dueMinor: unsignedMinor.nullable(),
  /** The quarter of model 130 to pay next — the one due now in its filing window, otherwise the current one — and its
   * deadline from the AEAT calendar of `tax-forecast`. */
  quarter: z.strictObject({
    form: z.string(), quarter: z.int().min(1).max(4), year: z.int(), from: day, through: day, dueOn: day,
    certainty: z.enum(["published", "statutory"]),
  }).nullable(),
  quarters: quarterState.array(),
  /** Quarters of the year before not paid after their deadline: shown as a debt to pay at once until paid. */
  carryover: z.strictObject({ year: z.int(), quarter: z.int().min(1).max(4), dueOn: day, unpaidMinor: unsignedMinor,
    /** «Требует сверки» rather than a debt said for sure. */
    review: z.literal(true).optional() }).array(),
  assumptions: z.string().array(), notes: z.string().array(),
  /** Costs of a filed 130 quarter entered, changed or removed after its filing (live minus filed): the estimate of a later
   *  open quarter counts them (RIRPF 110.1.a), the list of sources keeps the filed composition. Absent — none. */
  /** What the open quarter counts beyond a filed quarter's composition: its costs (no kind) and, K3b, its income (`income`). */
  afterFiling: z.strictObject({ quarter: z.int().min(1).max(4), minor: signedMinor, kind: z.literal("income").optional() }).array().optional(),
  sources: z.strictObject({
    // A correction counted by devengo is a negative row of income (small slice 6).
    income: sourceList(sourceRow.extend({ minor: signedMinor })),
    /** Negative — a supplier's refund. */
    expenses: sourceList(sourceRow.extend({ reason: expenseReason, minor: signedMinor })),
    payments: sourceList(taxPaymentRow),
  }),
});
export type TaxTarget = z.output<typeof taxTarget>;

export const setAside = z.strictObject({
  /** Past its deadline and not paid: to pay at once, never spread over months. */
  overdueMinor: unsignedMinor,
  /** What accrues or is due by `dueOn`: spread over this month and the ones left. */
  neededMinor: unsignedMinor,
  /** On the open autónomo accounts, up to what is needed; `null` — no balance of such an account. */
  reservedMinor: unsignedMinor.nullable(), monthlyMinor: unsignedMinor,
  /** Whole months from this one to the deadline's (10.04 → 20.04 is 0): the sum is split over `months + 1` transfers. */
  months: z.int().nonnegative(),
  /** `null` — every advance of the year is paid and nothing accrues. */
  dueOn: day.nullable(), review: needsReview,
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
