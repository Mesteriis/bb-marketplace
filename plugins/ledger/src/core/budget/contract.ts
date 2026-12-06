// Wire contract of the family budget. Spain (EUR) and Russia (RUB) apart; every sum carries its region's currency.
import { z } from "zod";
import { cashSuggestionView, walletLine } from "../accounts/cash-contract.ts";
import { categoryId, categoryView } from "../personal/categories.ts";
import { exchangePairView, exchangeRegion } from "../personal/exchange.ts";

const signedMinor = z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/u);
const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/u);
export const budgetMonthId = z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/u, "Месяц — ГГГГ-ММ.");
export const budgetRegion = z.enum(["ES", "RU"]);

export const mandatoryRow = z.strictObject({
  key: z.string(), kind: z.enum(["recurring", "tax", "credit"]), title: z.string(), date: z.iso.date().nullable(),
  minor: unsignedMinor.nullable(), minMinor: unsignedMinor.nullable(), maxMinor: unsignedMinor.nullable(), currency: z.string(),
  status: z.enum(["paid", "expected", "overdue", "decision", "review"]), source: z.enum(["owner", "category"]).nullable(),
  subscriptionId: z.string().nullable(), category: z.string().nullable(), review: z.literal("needs_review").nullable(), note: z.string().nullable(),
  /** A tax the owner may settle by his word: its obligation, the bank debits that may have paid it, what he said already. */
  reconcile: z.strictObject({ obligation: z.string(), candidates: z.strictObject({ account: z.string(), id: z.string(), date: z.iso.date(),
    minor: unsignedMinor }).array(), owner: z.enum(["debits", "paid_elsewhere", "unpaid"]).nullable() }).optional(),
  /** A paid tax the owner should still check: shown as a line of its own. */
  warning: z.string().optional(),
});
/** The owner's word on what paid a tax obligation: the debits he chose, «оплачено иначе» or «не оплачено». */
export const taxObligationKey = z.string().regex(/^(130|303):[0-9]{4}:[1-4]$|^100:[0-9]{4}$|^303r:[0-9]{4}:[1-4]:[1-9][0-9]?$/u);
export const taxLinkInput = z.union([
  z.strictObject({ obligation: taxObligationKey, debits: z.strictObject({ account: z.string().min(1).max(200), id: z.string().min(1).max(200) }).array().min(1).max(20) }),
  z.strictObject({ obligation: taxObligationKey, mark: z.enum(["paid_elsewhere", "unpaid"]) }),
]);
export type TaxLinkInput = z.output<typeof taxLinkInput>;
export const mandatoryRegion = z.strictObject({
  rows: mandatoryRow.array(), totalMinor: unsignedMinor, paidMinor: unsignedMinor, leftMinor: unsignedMinor,
  /** Rows in another currency than the region's: totalled apart in their own currency, never in the region's totals. */
  foreign: z.strictObject({ currency: z.string(), totalMinor: unsignedMinor, paidMinor: unsignedMinor, leftMinor: unsignedMinor }).array(),
});
export const categoryBudget = z.strictObject({
  category: z.string(), limitMinor: unsignedMinor, limitFrom: budgetMonthId, factMinor: signedMinor, leftMinor: signedMinor,
  expectedToDateMinor: unsignedMinor, paceOverMinor: unsignedMinor, over: z.boolean(),
});
export const regionBudget = z.strictObject({
  region: budgetRegion, currency: z.string(), day: z.int().min(0).max(31), days: z.int().min(28).max(31),
  categories: categoryBudget.array(),
  outsidePlan: z.strictObject({ minor: signedMinor, rows: z.strictObject({ category: z.string().nullable(), minor: signedMinor }).array() }),
  uncategorized: z.strictObject({ minor: signedMinor, count: z.int().nonnegative() }),
  /** «Обмен валюты»: own money changed between currencies, for reference; never income or spending. */
  exchange: exchangeRegion,
  autonomo: z.strictObject({ minor: signedMinor, count: z.int().nonnegative() }),
  income: z.strictObject({ actualMinor: signedMinor, expectedMinor: signedMinor }),
  freeLines: z.strictObject({ key: z.enum(["income", "mandatory", "budget", "outside", "autonomo", "taxes"]), label: z.string(),
    minor: signedMinor }).array(),
  mandatory: mandatoryRegion, budgetMinor: unsignedMinor, spentMinor: signedMinor, totalSpentMinor: signedMinor, freeMinor: signedMinor,
  /** Regular payments that are not mandatory now: the owner may mark one. */
  regular: z.strictObject({ subscriptionId: z.string(), title: z.string(), expectedMinor: unsignedMinor, owner: z.boolean().nullable() }).array(),
  /** The region's wallets and the ATM operations waiting to be confirmed as cash. */
  cash: z.strictObject({ wallets: walletLine.array(), suggestions: cashSuggestionView.array() }),
});
export type RegionBudgetView = z.output<typeof regionBudget>;
export const budgetMonthView = z.strictObject({
  month: budgetMonthId, today: z.iso.date(), ES: regionBudget, RU: regionBudget, categories: categoryView.array(),
  /** Why a tax line may be missing (e.g. «Налоги Испании» unavailable); shown under Spain. */
  notes: z.string().array(),
  /** Linked exchanges touching the month, with the deal's rate. */
  exchangePairs: exchangePairView.array(),
  /** The month's operations marked «Обмен валюты», both regions: what the owner may link into pairs. */
  exchangeOperations: z.strictObject({ account: z.string(), id: z.string(), date: z.iso.date(), minor: signedMinor, currency: z.string(),
    description: z.string(), accountTitle: z.string() }).array(),
});
export type BudgetMonthView = z.output<typeof budgetMonthView>;

export const limitProposal = z.strictObject({ category: z.string(), averageMinor: unsignedMinor, minor: unsignedMinor });
const limitChange = z.strictObject({ category: categoryId, minor: z.string().regex(/^[1-9][0-9]{0,17}$/u).nullable() });
export const limitVersionView = z.strictObject({
  region: budgetRegion, currency: z.string(), category: z.string(), from: budgetMonthId, minor: unsignedMinor.nullable(), at: z.iso.datetime(),
});

const cardRegion = z.strictObject({ currency: z.string(), spentMinor: signedMinor, budgetMinor: unsignedMinor, mandatoryLeftMinor: unsignedMinor,
  exchange: exchangeRegion });
export const budgetCardView = z.strictObject({
  month: budgetMonthId,
  /** `false` — Spain's tax deadlines are not counted yet for this data version: «обязательных осталось» is without them. */
  taxes: z.boolean(), ES: cardRegion, RU: cardRegion,
});
export type BudgetCardView = z.output<typeof budgetCardView>;

export const budgetRpcSchemas = {
  /** «Бюджет месяца» on «Обзор»: a light read that never rebuilds the taxes. */
  "budget.card": { input: z.strictObject({ month: budgetMonthId }), output: budgetCardView },
  "budget.month": { input: z.strictObject({ month: budgetMonthId }), output: budgetMonthView },
  /** The average of the three full months before `month`, rounded up; nothing is saved. */
  "budget.proposeLimits": {
    input: z.strictObject({ month: budgetMonthId, region: budgetRegion }),
    output: z.strictObject({ month: budgetMonthId, region: budgetRegion, currency: z.string(), months: budgetMonthId.array(), rows: limitProposal.array(),
      /** Whole percent of the three months' spending without a category: the proposal is that much too low. */
      uncategorizedPercent: z.int().min(0).max(100) }),
  },
  /** Limits from `from` on; `minor: null` takes a limit away. Only versions that differ are written. */
  "budget.saveLimits": {
    input: z.strictObject({ region: budgetRegion, from: budgetMonthId, limits: limitChange.array().min(1).max(100) }),
    output: z.strictObject({ changed: z.int().nonnegative() }),
  },
  "budget.limitHistory": {
    input: z.strictObject({ region: budgetRegion, category: categoryId.optional() }),
    output: z.strictObject({ rows: limitVersionView.array() }),
  },
  /** The owner's word on a regular payment: mandatory or not; `null` — by its category again. */
  /** The owner's word on a tax that «требует сверки»; the same word again changes nothing. */
  "budget.taxLink": { input: taxLinkInput, output: z.strictObject({ changed: z.boolean() }) },
  /** The obligation goes back to the automatic distribution. */
  "budget.taxUnlink": { input: z.strictObject({ obligation: taxObligationKey }), output: z.strictObject({ changed: z.boolean() }) },
  "budget.setMandatory": {
    input: z.strictObject({ subscriptionId: z.string().min(1).max(64), mandatory: z.boolean().nullable() }),
    output: z.strictObject({ subscriptionId: z.string(), mandatory: z.boolean().nullable(), changed: z.boolean() }),
  },
};
