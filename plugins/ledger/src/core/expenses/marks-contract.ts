import { z } from "zod";
import { bankLink, compensationMark, invoiceLink } from "./compensation.ts";
import { expense, original } from "./contracts.ts";

const id = z.string().min(1).max(256);
const key = z.strictObject({ projectId: expense.shape.projectId, expenseId: expense.shape.id });

/** One expense with its three marks: spent (with an optional debit), «есть инвойс» from any original, compensation. */
export const expenseLedgerRow = z.strictObject({
  expense,
  originals: z.array(original),
  spent: bankLink.nullable(),
  compensation: compensationMark,
  /** A confirmed calculation holds the expense: its fields, project and compensation stay as they are. */
  locked: z.boolean(),
});
export const compensationTotal = z.strictObject({
  clientId: id, currency: expense.shape.currency,
  dueMinor: z.string().regex(/^\d+$/), settledMinor: z.string().regex(/^\d+$/),
});

export const expenseMarkSchemas = {
  "expenses.compensationLedger": {
    input: z.strictObject({ year: z.int().min(2000).max(9999) }),
    output: z.strictObject({ rows: z.array(expenseLedgerRow), totals: z.array(compensationTotal) }),
  },
  "expenses.requestCompensation": { input: key.extend({ clientId: id }), output: expenseLedgerRow },
  "expenses.withdrawCompensation": { input: key, output: expenseLedgerRow },
  "expenses.settleCompensation": {
    input: key.extend({ on: z.iso.date(), invoice: invoiceLink.optional(), receipt: bankLink.optional() }),
    output: expenseLedgerRow,
  },
  "expenses.revertCompensation": { input: key, output: expenseLedgerRow },
  "expenses.linkSpent": { input: key.extend({ spent: bankLink.nullable() }), output: expenseLedgerRow },
  /** Corrects the fields; another `projectId` moves the expense with its originals, marks and links. */
  "expenses.update": { input: key.extend({ expense }), output: expenseLedgerRow },
} as const;

export type ExpenseLedgerRow = z.infer<typeof expenseLedgerRow>;
export type CompensationTotal = z.infer<typeof compensationTotal>;
