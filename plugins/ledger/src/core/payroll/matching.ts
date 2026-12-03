// Payroll reconciliation: bank payments of parsed payslips against incoming operations of the employment account.
import type { PayslipPayment } from "./payslip.ts";

/** A receipt may come from the day before the payroll date up to 20 days after it. */
export const matchWindowDays = 20;
export const matchLeadDays = 1;
export const onTimeDays = 2;

export type PayrollLabel =
  | { kind: "salary"; month: string }
  | { kind: "notSalary" }
  | { kind: "link"; payment: string };
/** The owner's decisions about one operation: its label and the payments it must not close automatically. */
export type PayrollMark = { operation: string; label: PayrollLabel | null; unlinked: readonly string[] };
export type PayrollOperation = { id: string; date: string; minor: string; description: string };
/** `payments: null` — the payslip could not be read; it is shown but takes no part in matching. */
export type PayrollPayslip = { month: string; document: string; payments: readonly PayslipPayment[] | null };
export type PaymentState = "received" | "late" | "expected" | "missing";

export const paymentKey = (payment: PayslipPayment) => `${payment.number}/${payment.date}/${payment.minor}`;

const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
const addDays = (date: string, days: number) => new Date((day(date) + days) * 86_400_000).toISOString().slice(0, 10);
const sameText = (text: string) => text.replace(/\s+/gu, " ").trim().toLowerCase();

export function reconcilePayroll({ payslips, operations, marks, today }: {
  payslips: readonly PayrollPayslip[]; operations: readonly PayrollOperation[]; marks: readonly PayrollMark[]; today: string;
}) {
  const incoming = operations.filter(row => BigInt(row.minor) > 0n)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const labels = new Map<string, PayrollLabel | null>();
  const unlinked = new Map<string, Set<string>>();
  for (const mark of marks) {
    if (mark.label || !labels.has(mark.operation)) labels.set(mark.operation, mark.label);
    const set = unlinked.get(mark.operation) ?? new Set<string>();
    for (const key of mark.unlinked) set.add(key);
    unlinked.set(mark.operation, set);
  }

  const payments = payslips.flatMap(slip => (slip.payments ?? []).map(row => ({ ...row, key: paymentKey(row) })))
    .sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number, "ru", { numeric: true }));
  // A link to a payment no longer in any payslip (replaced or removed) is stale: it neither holds the operation
  // back from automatic matching nor closes anything, and stays visible so the owner can clear it.
  const known = new Set(payments.map(row => row.key));
  const holds = (label: PayrollLabel | null | undefined) => Boolean(label) && !(label?.kind === "link" && !known.has(label.payment));
  const closing = new Map<string, { operation: PayrollOperation; manual: boolean }>();
  const used = new Set<string>();
  // The owner's links first: they hold whatever the amounts and dates.
  for (const operation of incoming) {
    const label = labels.get(operation.id);
    if (label?.kind !== "link" || closing.has(label.payment) || !known.has(label.payment)) continue;
    closing.set(label.payment, { operation, manual: true });
    used.add(operation.id);
  }
  // Then each payment, oldest first, takes the nearest unused operation with its amount within the window.
  for (const payment of payments) {
    if (closing.has(payment.key)) continue;
    const from = addDays(payment.date, -matchLeadDays);
    const until = addDays(payment.date, matchWindowDays);
    const match = incoming.filter(row => !used.has(row.id) && !holds(labels.get(row.id)) && row.minor === payment.minor &&
      row.date >= from && row.date <= until && !unlinked.get(row.id)?.has(payment.key))
      .sort((a, b) => day(a.date) - day(b.date) || a.id.localeCompare(b.id))[0];
    if (!match) continue;
    closing.set(payment.key, { operation: match, manual: false });
    used.add(match.id);
  }

  const view = (payment: typeof payments[number]) => {
    const closed = closing.get(payment.key);
    const { key, number, date, minor } = payment;
    if (!closed) {
      const state: PaymentState = today <= addDays(date, matchWindowDays) ? "expected" : "missing";
      return { key, number, date, minor, operation: null, state, delayDays: null, manual: false };
    }
    const delayDays = day(closed.operation.date) - day(date);
    const state: PaymentState = delayDays <= onTimeDays ? "received" : "late";
    return { key, number, date, minor, operation: { id: closed.operation.id, date: closed.operation.date }, state, delayDays, manual: closed.manual };
  };

  const salaryText = new Set([...closing.values()].map(row => sameText(row.operation.description)));
  const unmatched = incoming.filter(row => !used.has(row.id)).map(row => {
    const label = labels.get(row.id) ?? null;
    return { ...row, similar: salaryText.has(sameText(row.description)), mark: label };
  });

  const withPayslip = new Set(payslips.map(row => row.month));
  const missing = new Set<string>();
  for (const row of unmatched) {
    const month = row.mark?.kind === "salary" ? row.mark.month : !row.mark && row.similar ? row.date.slice(0, 7) : null;
    if (month && !withPayslip.has(month)) missing.add(month);
  }

  const received = new Map<string, bigint>();
  const receive = (operation: PayrollOperation) => {
    const month = operation.date.slice(0, 7);
    received.set(month, (received.get(month) ?? 0n) + BigInt(operation.minor));
  };
  for (const row of closing.values()) receive(row.operation);
  for (const row of unmatched) if (row.mark?.kind === "salary") receive(row);

  const months = [
    ...payslips.map(slip => ({
      month: slip.month, document: slip.document as string | null,
      status: slip.payments ? "parsed" as const : "unrecognized" as const,
      payments: payments.filter(row => slip.payments?.some(own => paymentKey(own) === row.key)).map(view),
    })),
    ...[...missing].map(month => ({ month, document: null, status: "missing" as const, payments: [] })),
  // Newest month first; within a month the recognized payslip comes before an unrecognized one.
  ].sort((a, b) => b.month.localeCompare(a.month) || Number(a.status === "unrecognized") - Number(b.status === "unrecognized"));

  return {
    months,
    unmatched,
    missingPayslips: [...missing].sort(),
    received: [...received].sort(([a], [b]) => a.localeCompare(b)).map(([month, minor]) => ({ month, minor: minor.toString() })),
  };
}

export type PayrollReconciliation = ReturnType<typeof reconcilePayroll>;
