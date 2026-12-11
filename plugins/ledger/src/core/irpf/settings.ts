// The owner's word on an IRPF year: the advance rate of 2027 (19 or 20 %, waits for the accountant), withholdings, and the
// figures of the income from Russia for the reference line of the annual estimate.
import { z } from "zod";

const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/u);

export const foreignIncome = z.strictObject({
  /** Income from Russia of the year (ЭКОС, gross), EUR cents. */
  incomeMinor: unsignedMinor,
  /** Tax paid in Russia on it (НДФЛ withheld), EUR cents. */
  taxMinor: unsignedMinor,
  /** Where the figures come from (a 2-НДФЛ statement, the payslips, the rate used). */
  source: z.string().trim().min(1).max(500),
});
export type ForeignIncome = z.output<typeof foreignIncome>;

export const irpfYearSettings = z.strictObject({
  year: z.int().min(2000).max(2100),
  /** The model 130 rate of the year when it depends on an earlier year's turnover (2027: art. 101.11 LIRPF); `null` — unknown. */
  advanceRatePercent: z.union([z.literal(19), z.literal(20)]).nullable(),
  /** IRPF withheld by clients over the year, cents. */
  withholdingMinor: unsignedMinor,
  foreign: foreignIncome.nullable(),
  /** `needs_review` until the accountant confirms. */
  review: z.enum(["needs_review", "confirmed"]),
  /** The owner closed the year (the return is filed elsewhere): its deductions are frozen. Absent before thresholds. */
  closed: z.boolean().optional(),
  /** Individual or joint filing (art. 84 LIRPF); absent — joint where open (F2). */
  filing: z.enum(["individual", "joint"]).optional(),
  /**
   * The criterion of imputation of the year: devengo (art. 14.1.b LIRPF) or cobros y pagos (art. 7.2 RIRPF, chosen in the
   * return for three years at least); absent — not set (income by payment, as before, with a warning).
   */
  incomeCriterion: z.enum(["accrual", "cash"]).optional(),
  /** Model 130, casilla 06: the clients' IRPF withholdings of each quarter, cents; absent — not entered (0, as before). */
  withholdingQuartersMinor: z.tuple([unsignedMinor, unsignedMinor, unsignedMinor, unsignedMinor]).optional(),
  /**
   * Model 130, casilla 13 (art. 110.3.c RIRPF): the activity's net income of the year before — `none`: there was no
   * activity (counted as zero); absent — not entered (no reduction, as before, with a warning).
   */
  /**
   * Art. 58 LIRPF: the owner confirms the children of the questionnaire meet its conditions in the year (under 25 at
   * 31 December, living with him, income up to 8 000 €, no own return above 1 800 €); absent — not set (not counted).
   */
  childrenMinimum: z.enum(["yes", "no"]).optional(),
  /**
   * Art. 32.3 LIRPF («podrán»): the 20 % reduction of the net income of a new activity, the first positive year and the next
   * (no activity the year before; not when more than half the income comes from the former employer); absent — not set.
   */
  startReduction: z.enum(["yes", "no"]).optional(),
  /** Art. 62.2 RIRPF: model 100 paid whole or split 60/40 (the second part by 5 November); absent — not set (split, as before). */
  annualPayment: z.enum(["whole", "split"]).optional(),
  previousNet: z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("none") }),
    z.strictObject({ kind: z.literal("amount"), minor: unsignedMinor })]).optional(),
});
export type IrpfYearSettings = z.output<typeof irpfYearSettings>;

/**
 * The year's decisions as «Решения года» edits them: the stored row above (its layout is the one earlier builds read:
 * never a new field there — review A, finding 2) and, kept apart from it, `previousWithholdingShareBps` — art. 109.1
 * RIRPF: the share of the activity's income of the year before subject to withholding, basis points; the owner's figure
 * when Ledger has no issued invoices of that year (otherwise the book counts it); absent — not entered.
 */
export const irpfYearDecisions = irpfYearSettings.extend({ previousWithholdingShareBps: z.number().int().min(0).max(10_000).optional() });
export type IrpfYearDecisions = z.output<typeof irpfYearDecisions>;

export const defaultSettings = (year: number): IrpfYearSettings =>
  ({ year, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review" });

export function settingsFor(rows: readonly IrpfYearSettings[], year: number): IrpfYearSettings & { stored: boolean } {
  const own = rows.find(row => row.year === year);
  return own ? { ...own, stored: true } : { ...defaultSettings(year), stored: false };
}
