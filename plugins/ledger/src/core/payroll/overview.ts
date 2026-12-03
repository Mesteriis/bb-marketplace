// What the payroll reconciliation leaves to the owner, for «Ближайшие сверки» on the overview.
import { z } from "zod";
import { month } from "../billing/contracts.ts";
import type { PayrollView } from "./contract.ts";

const count = z.int().nonnegative();
const minor = z.string().regex(/^\d+$/);
const total = z.strictObject({ count, minor });
export const payrollPendingSchema = z.strictObject({
  /** Months with salary receipts but no payslip. */
  missingPayslips: z.array(month),
  /** Payments whose window closed without a receipt, over all payslips. */
  notReceived: total,
  /** Payments received later than on time, from payslips of the chosen month and the one before. */
  late: total.extend({ maxDays: count }),
  /** Receipts without a payslip that look like salary and are undecided, and receipts whose manual link no longer holds. */
  withoutPayslip: total,
});
export type PayrollPending = z.output<typeof payrollPendingSchema>;

const previousMonth = (id: string) => {
  const [year, number] = id.split("-").map(Number);
  return new Date(Date.UTC(year, number - 2, 1)).toISOString().slice(0, 7);
};

export function payrollPending(view: PayrollView, chosen: string): PayrollPending {
  const recent = new Set([chosen, previousMonth(chosen)]);
  const payments = view.months.flatMap(row => row.payments.map(payment => ({ ...payment, month: row.month })));
  const sum = (rows: readonly { minor: string }[]) => rows.reduce((value, row) => value + BigInt(row.minor), 0n).toString();
  const missing = payments.filter(row => row.state === "missing");
  const late = payments.filter(row => row.state === "late" && recent.has(row.month));
  // Other receipts (cashback, own transfers) are listed on the reconciliation screen, not counted here.
  // A link still on an unmatched receipt points at a payment that is gone (or taken): it waits for the owner too.
  const open = view.unmatched.filter(row => (row.mark === null && row.similar) || row.mark?.kind === "link");
  return {
    missingPayslips: view.missingPayslips,
    notReceived: { count: missing.length, minor: sum(missing) },
    late: { count: late.length, minor: sum(late), maxDays: Math.max(0, ...late.map(row => row.delayDays ?? 0)) },
    withoutPayslip: { count: open.length, minor: sum(open) },
  };
}
