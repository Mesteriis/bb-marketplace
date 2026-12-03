// Wire contract of the payroll reconciliation: the employment account's statement against the payslips' payments.
import { z } from "zod";
import { month } from "../billing/contracts.ts";
import { maxDocumentBytes } from "../documents/model.ts";
import { settlementForContract } from "../registry/model.ts";

const minor = z.string().regex(/^-?\d+$/);
const operationId = z.string().min(1).max(256);
const paymentKey = z.string().regex(/^\d{1,20}\/\d{4}-\d{2}-\d{2}\/\d{1,20}$/);

export const payrollLabel = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("salary"), month }),
  z.strictObject({ kind: z.literal("notSalary") }),
  z.strictObject({ kind: z.literal("link"), payment: paymentKey }),
]);
/** One operation's stored decisions; `unlinked` are payments it must not close automatically. */
export const payrollMarkBody = z.strictObject({
  label: payrollLabel.nullable(),
  unlinked: z.array(paymentKey).max(100),
  selection: settlementForContract,
  author: z.string().min(1).max(256),
  recordedAt: z.iso.datetime(),
});
export type PayrollMarkBody = z.infer<typeof payrollMarkBody>;

export const payrollAction = z.discriminatedUnion("kind", [
  ...payrollLabel.options,
  z.strictObject({ kind: z.literal("unlink"), payment: paymentKey }),
  z.strictObject({ kind: z.literal("clear") }),
]);
export type PayrollAction = z.infer<typeof payrollAction>;

const statement = settlementForContract.extend({
  format: z.enum(["pdf", "csv"]),
  /** Base64 for a PDF, text for a CSV. */
  content: z.string().min(1).max(4 * Math.ceil(maxDocumentBytes / 3)),
});
const preview = z.strictObject({
  counts: z.strictObject({ insert: z.int().nonnegative(), same: z.int().nonnegative(), conflict: z.int().nonnegative(),
    /** Rows waiting for the owner's decision on a ZenMoney operation; present when there are any. */
    pending: z.int().nonnegative().optional() }),
  conflicts: z.array(operationId),
  token: z.hash("sha256"),
  operations: z.int().positive(),
});

const payment = z.strictObject({
  key: paymentKey, number: z.string(), date: z.iso.date(), minor,
  operation: z.strictObject({ id: operationId, date: z.iso.date() }).nullable(),
  state: z.enum(["received", "late", "expected", "missing"]),
  delayDays: z.int().nullable(),
  manual: z.boolean(),
});
export const payrollView = z.strictObject({
  months: z.array(z.strictObject({
    month, document: z.string().nullable(), status: z.enum(["parsed", "unrecognized", "missing"]), payments: z.array(payment),
  })),
  unmatched: z.array(z.strictObject({
    id: operationId, date: z.iso.date(), minor, description: z.string(), similar: z.boolean(), mark: payrollLabel.nullable(),
  })),
  missingPayslips: z.array(month),
  received: z.array(z.strictObject({ month, minor })),
  today: z.iso.date(),
});
export type PayrollView = z.output<typeof payrollView>;

export const payrollRpcSchemas = {
  "payroll.view": { input: settlementForContract, output: payrollView },
  "payroll.previewImport": { input: statement, output: preview },
  "payroll.applyImport": {
    input: statement.extend({ confirmation: z.hash("sha256") }),
    output: preview.extend({ document: z.string().nullable() }),
  },
  "payroll.mark": { input: settlementForContract.extend({ operation: operationId, action: payrollAction }), output: payrollView },
};
