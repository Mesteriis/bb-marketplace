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
  /**
   * The filed 303 that claimed a deduction for its invoice: a later date of receipt or other IVA edit is only a fact
   * (`certain: false` — a composition Ledger fixed, not the owner's record of the form). Absent — in no filed quarter, or
   * filed with no deduction (its rest, if any, counts in a later quarter — art. 99.Tres LIVA).
   */
  filedIn: z.strictObject({ year: z.int(), quarter: z.int().min(1).max(4), deducted: z.boolean(), certain: z.boolean() }).optional(),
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
  /** A new expense and, in the same transaction, the client who reimburses it (null: none). */
  "expenses.create": { input: z.strictObject({ expense, clientId: id.nullable() }), output: expenseLedgerRow },
  /**
   * Corrects the fields; another `projectId` moves the expense with its originals, marks and links. `clientId`, when
   * given, marks or withdraws «к компенсации» in the same transaction.
   */
  "expenses.update": { input: key.extend({ expense, clientId: id.nullable().optional() }), output: expenseLedgerRow },
} as const;

export type ExpenseLedgerRow = z.infer<typeof expenseLedgerRow>;
export type CompensationTotal = z.infer<typeof compensationTotal>;
