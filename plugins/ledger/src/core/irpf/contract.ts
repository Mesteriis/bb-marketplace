// Wire contract of «IRPF»: the year's deductions under estimación directa simplificada, the fixed assets and their
// depreciation, the annual estimate of model 100 and the owner's word on the year. Every figure waits for the accountant.
import { z } from "zod";
import { needsReview } from "../cashflow/contract.ts";
import { vatBasis, vatTreatment } from "../spain-tax/contract.ts";
import { taxResidence } from "../spain-tax/residence.ts";
import { assetGroup, fixedAsset } from "./assets.ts";
import { lowValueRule, lowValueRuleWire } from "./low-value.ts";
import { familyStatus, filingKind } from "./family.ts";
import { irpfYearDecisions } from "./settings.ts";

const signedMinor = z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/u);
const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/u);
const day = z.iso.date();
const year = z.int().min(2000).max(2100);
const quarter = z.int().min(1).max(4);
const expenseKey = z.strictObject({ projectId: z.string().min(1).max(256), expenseId: z.string().min(1).max(256) });

export const deductionRow = z.strictObject({
  id: z.string(), quarter, date: day, title: z.string(),
  /** The bank account of a debit; `null` for an invoice. */
  account: z.string().nullable(), expense: expenseKey.nullable(), reference: z.string().nullable(),
  /** An IVA row of slice A, or outside IVA (RETA, bank fees). */
  treatment: z.union([vatTreatment, z.literal("outside_vat")]), basis: vatBasis,
  reason: z.enum(["expense", "subscription", "business"]),
  /** What it cost (the invoice or the debit) and the IVA of it deducted in model 303 (not an IRPF expense). */
  paidMinor: signedMinor, vatDeductedMinor: signedMinor,
  /** The IRPF expense; `null` — not counted (no EUR amount); negative — a supplier's refund. */
  irpfMinor: signedMinor.nullable(),
  /**
   * The IRPF expense before the owner's share of business use (review of small slice 5): a fixed asset made of it takes this
   * whole — an indivisible element is never partly afecto (art. 29.2 LIRPF). Absent — no share was taken.
   */
  wholeMinor: signedMinor.optional(),
  /** The fixed asset this expense became: it is depreciated instead. */
  assetId: z.string().nullable(),
  /** Looks like equipment: a hint to depreciate it, never applied by itself. */
  candidate: z.string().nullable(),
  reimbursed: z.boolean(), note: z.string().nullable(),
});
export type DeductionRow = z.output<typeof deductionRow>;

export const depreciationRow = z.strictObject({
  asset: fixedAsset, yearMinor: unsignedMinor, method: z.enum(["table", "free"]),
  /** Written off at once by which version; second-hand; over the year's cap. */
  note: z.string().nullable(),
  /** The escaso valor version that decided (priority and basis), those it outranked, a conflict of equal priorities. */
  rule: z.string().nullable(), overridden: z.string().array(), conflict: z.boolean(),
  beforeMinor: unsignedMinor, leftMinor: unsignedMinor,
  daysInYear: z.int(), daysInService: z.int(), ratePercent: z.int(), groupLabel: z.string(),
});
export type DepreciationRowView = z.output<typeof depreciationRow>;

export const deductionsView = z.strictObject({
  year, review: needsReview, activityFrom: day.nullable(),
  quarters: z.strictObject({ quarter, expensesMinor: signedMinor, depreciationMinor: unsignedMinor, totalMinor: signedMinor, count: z.int() }).array(),
  rows: deductionRow.array(), depreciation: depreciationRow.array(),
  expensesMinor: signedMinor, depreciationMinor: unsignedMinor, totalMinor: signedMinor,
  issues: z.string().array(), assumptions: z.string().array(),
  /**
   * Quarters whose 130 is filed keep the rows they were filed with; what appeared or changed later for them is listed here,
   * never applied (a correction in a later period or a complementaria is the owner's decision). Absent — no filed quarter.
   */
  afterFiling: z.strictObject({ quarter, id: z.string(), date: day, title: z.string(), filedMinor: signedMinor.nullable(),
    nowMinor: signedMinor.nullable(), differenceMinor: signedMinor,
    /** The quarter was filed before this version and fixed at the update: whether the row was in the filed form is unknown. */
    unknown: z.literal(true).optional() }).array().optional(),
});
export type DeductionsView = z.output<typeof deductionsView>;

export const assetInput = z.strictObject({
  /** Absent — a new asset. */
  id: z.string().min(1).max(256).nullable(),
  title: z.string().trim().min(1).max(255), group: assetGroup, inServiceOn: day, isNew: z.boolean(),
  /** A software licence or another intangible item: never written off at once (art. 12.3.e LIS). */
  intangible: z.boolean().optional(),
  /** From a Ledger expense: its cost is the expense's IRPF amount. */
  source: expenseKey.nullable(),
  /** Without a source: the IRPF cost (without the IVA deducted). */
  costMinor: unsignedMinor.nullable(),
});
export type AssetInput = z.output<typeof assetInput>;

export const assetPreview = z.strictObject({
  asset: fixedAsset,
  /** The expense that leaves the deductions of its year (0 without a source). */
  expenseMinor: signedMinor,
  /** Depreciation of the asset's first year and of this year. */
  firstYear: year, firstYearMinor: unsignedMinor, method: z.enum(["table", "free"]),
  /** First-year deductions after − before: negative lowers them. */
  differenceMinor: signedMinor, text: z.string(),
  /** A manual asset that looks like an expense already deducted (sum ±1 %, date ±10 days). */
  warning: z.string().nullable(),
});
export type AssetPreview = z.output<typeof assetPreview>;

export const annualLine = z.strictObject({ key: z.string(), label: z.string(), minor: signedMinor.nullable(), note: z.string().nullable() });
const scaleResult = z.strictObject({ label: z.string(), scaleMinor: unsignedMinor, minimumScaleMinor: unsignedMinor, cuotaMinor: unsignedMinor });

const filingVariant = z.strictObject({ baseMinor: unsignedMinor, minimumMinor: unsignedMinor, cuotaMinor: unsignedMinor.nullable(),
  resultMinor: signedMinor.nullable() });
/** Individual and joint filing side by side (art. 84 LIRPF); the main result follows `selected`. */
export const filingView = z.strictObject({
  available: z.boolean(), selected: z.enum(["individual", "joint"]),
  /** `false` — the variant is the default, not the owner's word. */
  chosen: z.boolean(), reason: z.string().nullable(),
  individual: filingVariant,
  joint: filingVariant.extend({ reductionMinor: unsignedMinor, unusedMinor: unsignedMinor, spouseIncomeMinor: unsignedMinor }).nullable(),
  /** Joint − individual result: below zero joint pays less. */
  differenceMinor: signedMinor.nullable(), children: z.int().nonnegative(),
});
export type FilingView = z.output<typeof filingView>;

export const annualView = z.strictObject({
  year, review: needsReview,
  /** `non_resident` — the year's residence is not Spain; `unsupported` — no scales for the year. */
  status: z.enum(["estimated", "non_resident", "unsupported"]),
  residence: z.strictObject({ country: z.enum(["ES", "RU"]), source: z.string(), includeForeign: z.boolean(), stored: z.boolean() }),
  /** K2b: where income and costs come from — the record books (by cash, an open year) or the calculation's own selection
   * (devengo, a closed year: its figures as fixed). */
  source: z.enum(["books", "calculation"]),
  /** Why the calculation, not the books: `accrual` — the year by devengo; `closed` — the year closed, its figures as fixed;
   *  `outside` — the books do not count this year. `null` — the books. */
  sourceReason: z.enum(["accrual", "closed", "outside"]).nullable(),
  // Signed (small slice 6): by devengo a year may hold only a negative correction — rendimiento negativo, shown as it is.
  incomeMinor: signedMinor, expensesMinor: signedMinor,
  netPreviousMinor: signedMinor, allowanceMinor: unsignedMinor, netMinor: signedMinor, baseMinor: unsignedMinor, minimumMinor: unsignedMinor,
  state: scaleResult, region: scaleResult,
  cuotaMinor: unsignedMinor.nullable(), advancesMinor: unsignedMinor, withholdingMinor: unsignedMinor,
  /** To pay (positive) or to get back (negative); `null` when not counted. */
  resultMinor: signedMinor.nullable(),
  advances: z.strictObject({ quarter, filedMinor: unsignedMinor.nullable(), estimateMinor: unsignedMinor.nullable(), note: z.string().nullable() }).array(),
  lines: annualLine.array(),
  /** Income from Russia: `off` — not counted (default); `missing` — on, the figures not entered; `counted` — a reference line. */
  foreign: z.discriminatedUnion("state", [
    z.strictObject({ state: z.literal("off") }),
    z.strictObject({ state: z.literal("missing") }),
    z.strictObject({ state: z.literal("counted"), incomeMinor: unsignedMinor, taxMinor: unsignedMinor, source: z.string(),
      workNetMinor: unsignedMinor, baseWithMinor: unsignedMinor, cuotaWithMinor: unsignedMinor,
      /** Art. 80.2 LIRPF: the average rate, a percentage with two decimals, in basis points. */
      averageRateBps: z.int().min(0), creditMinor: unsignedMinor,
      extraMinor: signedMinor,
      /** The variant without the credit (the treaty may leave the Russian tax uncreditable): extra cuota and the result. */
      noCredit: z.strictObject({ extraMinor: signedMinor, resultMinor: signedMinor }),
      /** The owner's variant when «Учитывать в расчётах» is on; `null` — not counted. */
      variant: z.enum(["art80", "none"]).nullable(),
      /** The year's result with Russia, shown beside the main one; `included` — «Учитывать в расчётах» is on and the main
       * result is this one. */
      resultWithMinor: signedMinor, included: z.boolean(), complete: z.boolean() }),
  ]),
  filing: filingView,
  assumptions: z.string().array(), notes: z.string().array(),
});
export type AnnualView = z.output<typeof annualView>;

export const rulesView = z.strictObject({
  rows: lowValueRule.extend({ effectiveFrom: day }).array(),
  /** The last day of the closed periods (a filed 130 or 100, a year closed by the owner); `null` — none. */
  closedThrough: day.nullable(), firstOpenDay: day.nullable(),
});
export type RulesView = z.output<typeof rulesView>;
export const rulePreview = z.strictObject({
  rule: lowValueRule, ok: z.boolean(), reason: z.string().nullable(), firstOpenDay: day.nullable(),
  /** Assets whose write-off the version changes; those of closed periods never do. */
  affected: z.strictObject({ assetId: z.string(), title: z.string(), inServiceOn: day, before: z.enum(["free", "table"]),
    after: z.enum(["free", "table"]),
    /** The version that decides it with the new one, its priority and basis, and the versions it outranks. */
    rule: z.string(), overridden: z.string().array() }).array(),
  text: z.string(),
});
export type RulePreview = z.output<typeof rulePreview>;

export const settingsView = irpfYearDecisions.extend({ stored: z.boolean() });
export const residenceView = z.strictObject({ rows: taxResidence.extend({ stored: z.boolean() }).array() });

export const irpfRpcSchemas = {
  "irpf.deductions": { input: z.strictObject({ year }), output: deductionsView },
  "irpf.previewAsset": { input: assetInput, output: assetPreview },
  /** Saves an asset; an expense becomes it only by this call. A repeat changes nothing. */
  "irpf.saveAsset": { input: assetInput, output: z.strictObject({ asset: fixedAsset, changed: z.boolean() }) },
  "irpf.removeAsset": { input: z.strictObject({ id: z.string().min(1).max(256) }), output: z.strictObject({ removed: z.boolean() }) },
  "irpf.annual": { input: z.strictObject({ year }), output: annualView },
  "irpf.settings": { input: z.strictObject({ year }), output: settingsView },
  /** `warnings` — closing the year froze assets in a conflict of escaso valor versions by the table. */
  "irpf.saveSettings": { input: irpfYearDecisions, output: z.strictObject({ settings: irpfYearDecisions, changed: z.boolean(),
    warnings: z.string().array() }) },
  /** Tax residence by year: stored years and the default of the current one. */
  "irpf.residence": { input: z.strictObject({}), output: residenceView },
  /** «Escaso valor» versions: the law's and the owner's, with the closed periods. */
  "irpf.rules": { input: z.strictObject({}), output: rulesView },
  "irpf.previewRule": { input: lowValueRuleWire, output: rulePreview },
  /** An owner's version; refused when it would reach into a closed period. A repeat changes nothing. */
  "irpf.saveRule": { input: lowValueRuleWire, output: z.strictObject({ rule: lowValueRule, changed: z.boolean() }) },
  "irpf.removeRule": { input: z.strictObject({ id: z.string().min(1).max(256) }), output: z.strictObject({ removed: z.boolean() }) },
  "irpf.saveResidence": { input: taxResidence, output: z.strictObject({ residence: taxResidence, changed: z.boolean() }) },
  /** The family questionnaire; `stored: false` — not filled yet. */
  "irpf.family": { input: z.strictObject({}), output: z.strictObject({ family: familyStatus.nullable(), stored: z.boolean() }) },
  "irpf.saveFamily": { input: familyStatus, output: z.strictObject({ family: familyStatus, changed: z.boolean() }) },
  /** The year's filing; refused for a closed year, a year with a filed 100, or where joint is not open. */
  "irpf.saveFiling": { input: z.strictObject({ year, filing: filingKind }), output: z.strictObject({ year, filing: filingKind, changed: z.boolean() }) },
  /** What «открыть год заново» changes: model 100 as fixed at the closing and as today's data count it; nothing is written. */
  "irpf.previewReopen": { input: z.strictObject({ year }), output: z.strictObject({ year, beforeMinor: z.string().nullable(),
    afterMinor: z.string().nullable(), text: z.string(), token: z.hash("sha256") }) },
  /** Opens a closed year with the preview's token; refused while its model 100 is filed in the AEAT archive. */
  "irpf.reopenYear": { input: z.strictObject({ year, confirmation: z.hash("sha256") }), output: z.strictObject({ year, reopened: z.boolean() }) },
} as const;
