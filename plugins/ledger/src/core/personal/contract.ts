// Wire contract of the owner's personal operations: labels, categories, rules and a month's totals.
import { z } from "zod";
import { categoryId, categoryName, categoryType, categoryView } from "./categories.ts";
import { reasonText, settableSphere, sphere } from "./label.ts";
import { rule, ruleBody } from "./rules.ts";

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/u);
const signedMinor = z.string().regex(/^-?(0|[1-9][0-9]*)$/u);
export const operationKey = z.strictObject({ account: z.string().min(1).max(256), id: z.string().min(1).max(256) });
export type OperationKey = z.output<typeof operationKey>;
const region = z.enum(["ES", "RU"]);
const labelSource = z.enum(["transfer", "owner", "exchange", "rule", "zenmoney", "default"]);

export const personalOperation = operationKey.extend({
  date: z.iso.date(), minor: signedMinor, currency: z.string(), description: z.string(),
  accountTitle: z.string(), region, sphere, category: categoryId.nullable(), reason: z.string().nullable(), source: labelSource,
  ruleId: z.string().nullable(),
  /** The client invoice an incoming payment was reconciled with. */
  invoice: z.strictObject({ archive: z.string(), year: z.int(), number: z.union([z.int(), z.string()]) }).nullable(),
  /** The expense whose «Потрачено» names this debit. */
  expense: z.strictObject({ projectId: z.string(), expenseId: z.string() }).nullable(),
  /** The subscription this debit belongs to (part 4); null when none. */
  subscription: z.strictObject({ id: z.string(), title: z.string() }).nullable(),
  /** A side of a confirmed transfer that is an exchange by a label (small slice 16.2): the screen offers «Обмен» and its
   *  reset only. Absent on every other row (a transfer shown as one says so by its sphere). */
  transferSide: z.literal(true).optional(),
});
export type PersonalOperation = z.output<typeof personalOperation>;

export const operationFilter = z.strictObject({
  region: region.optional(), account: z.string().min(1).max(256).optional(), month: month.optional(),
  sphere: sphere.optional(),
  /** A category id, or `none` for «Без категории». */
  category: z.union([categoryId, z.literal("none")]).optional(),
  search: z.string().trim().min(1).max(200).optional(),
  page: z.int().min(0).max(10_000).optional(),
});
export type OperationFilter = z.output<typeof operationFilter>;
export const operationsPageSize = 100;

const ruleView = rule.extend({ position: z.int().nonnegative() });
const preview = z.strictObject({
  ruleId: z.string(), count: z.int().nonnegative(),
  byCategory: z.array(z.strictObject({ sphere: settableSphere.nullable(), category: categoryId.nullable(), count: z.int().positive() })),
  /** Matching operations the rule does not reach, and why: a confirmed transfer, a client's payment, a payslip's salary, a
   * Ledger expense. */
  excluded: z.array(z.strictObject({ reason: z.enum(["transfer", "client_payment", "salary", "expense"]), count: z.int().positive() })),
  token: z.hash("sha256"),
});
// Sums are signed: refunds in an expense category may outweigh its purchases in a month.
const totals = z.strictObject({ incomeMinor: signedMinor, expensesMinor: signedMinor });
const line = z.strictObject({ category: categoryId.nullable(), minor: signedMinor, sharePercent: z.number() });
export const monthSummarySchema = z.strictObject({
  month,
  regions: z.array(z.strictObject({
    region,
    currencies: z.array(z.strictObject({
      currency: z.string(), incomeMinor: signedMinor, expensesMinor: signedMinor, netMinor: signedMinor,
      expenses: line.array(), income: line.array(),
      spheres: z.array(z.strictObject({ sphere: z.enum(["personal", "business", "employment"]), incomeMinor: signedMinor, expensesMinor: signedMinor, netMinor: signedMinor })),
      previous: totals, average: totals,
    })),
  })),
});

export const personalRpcSchemas = {
  "personal.operations": {
    input: operationFilter,
    output: z.strictObject({
      rows: personalOperation.array(), total: z.int().nonnegative(), page: z.int().nonnegative(), pages: z.int().nonnegative(),
      accounts: z.array(z.strictObject({ id: z.string(), title: z.string(), region })),
    }),
  },
  /** Labels 1–500 operations at once; `clear` returns them to the rules and defaults. */
  "personal.label": {
    input: z.strictObject({
      operations: operationKey.array().min(1).max(500),
      sphere: settableSphere.optional(), category: categoryId.nullable().optional(), reason: reasonText.optional(),
      clear: z.literal(true).optional(),
    }),
    output: z.strictObject({ changed: z.int().nonnegative(), rows: personalOperation.array() }),
  },
  "personal.categories": { input: z.strictObject({}), output: z.strictObject({ categories: categoryView.array() }) },
  /** `id` comes with the request, so a repeat returns the category made the first time. */
  "personal.createCategory": {
    input: z.strictObject({ id: z.uuid(), name: categoryName, type: categoryType }), output: categoryView,
  },
  "personal.renameCategory": { input: z.strictObject({ id: categoryId, name: categoryName }), output: categoryView },
  "personal.hideCategory": { input: z.strictObject({ id: categoryId, hidden: z.boolean() }), output: categoryView },
  /** `broken`: stored rules that no longer pass the checks; they label nothing and may only be deleted. */
  "personal.rules": {
    input: z.strictObject({}),
    output: z.strictObject({ rules: ruleView.array(), broken: z.array(z.strictObject({ id: z.string(), text: z.string() })) }),
  },
  "personal.createRule": { input: ruleBody.extend({ id: z.uuid() }), output: ruleView },
  "personal.updateRule": { input: ruleBody.extend({ id: rule.shape.id }), output: ruleView },
  "personal.reorderRules": { input: z.strictObject({ order: rule.shape.id.array().max(500) }), output: z.strictObject({ rules: ruleView.array() }) },
  /** Before a change or removal: how many operations the rule's earlier labels move to (another rule or the defaults). */
  "personal.ruleImpact": {
    input: ruleBody.partial().extend({ id: rule.shape.id, delete: z.literal(true).optional() }),
    output: z.strictObject({ count: z.int().nonnegative() }),
  },
  "personal.deleteRule": { input: z.strictObject({ id: rule.shape.id }), output: z.strictObject({ deleted: z.boolean() }) },
  "personal.previewRule": { input: z.strictObject({ id: rule.shape.id }), output: preview },
  "personal.applyRule": {
    input: z.strictObject({ id: rule.shape.id, confirmation: z.hash("sha256") }),
    output: z.strictObject({ ruleId: z.string(), changed: z.int().nonnegative() }),
  },
  "personal.summary": { input: z.strictObject({ month }), output: monthSummarySchema },
};
