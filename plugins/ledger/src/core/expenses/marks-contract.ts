import { z } from "zod";
import { bankLink, compensationMark, compensationWay, invoiceLink } from "./compensation.ts";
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
  /** A settled mark: how the reimbursement counts and what it means for the tax (small slice 19). */
  compensationNote: z.string().nullable(),
  /** «Отдельным платежом» with no incoming payment of the client in sight: a warning, never a refusal. */
  compensationWarning: z.string().nullable(),
});
/** An incoming bank operation a separate reimbursement may name. */
export const compensationReceipt = z.strictObject({
  account: id, operationId: id, date: z.iso.date(), minor: z.string().regex(/^[1-9][0-9]*$/), currency: z.string(), description: z.string(),
});
/** An invoice of the client's contract a reimbursement may sit in; the archive's count as Ledger's. */
export const compensationInvoice = z.strictObject({
  contractId: id, month: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/), number: z.string(),
  source: z.enum(["issued", "imported", "manual"]), paidOn: z.iso.date().nullable(),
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
    /** `way` is required: without it the server refuses in words (small slice 19); `invoice` — with «invoice» only. */
    input: key.extend({ way: compensationWay.optional(), on: z.iso.date(), invoice: invoiceLink.optional(), receipt: bankLink.optional() }),
    output: expenseLedgerRow,
  },
  /**
   * What «Компенсировано» offers: the invoices of the expense's client for «в составе счёта», oldest month first; for
   * «отдельным платежом» the incoming bank operations in the expense's currency from its day on, newest first (at most 200).
   */
  "expenses.compensationChoices": { input: key, output: z.strictObject({ invoices: z.array(compensationInvoice), receipts: z.array(compensationReceipt) }) },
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
export type CompensationInvoice = z.infer<typeof compensationInvoice>;
export type CompensationReceipt = z.infer<typeof compensationReceipt>;
