// How a client's reimbursement of an expense counts (small slice 19): «в составе счёта клиенту» — the expense is
// deducted in full and the reimbursement is income inside the invoice's payment; «отдельным платежом» — the expense is
// lowered on the day of the reimbursement (art. 28.1 LIRPF). The owner chooses it; what follows is shown on the row.
import { businessShare } from "../books/amounts.ts";
import { moneyText } from "../money.ts";
import type { CompensationMark, CompensationWay, InvoiceLink } from "./compensation.ts";

export { compensationWay, type CompensationWay } from "./compensation.ts";

/** An invoice of the client's contract a reimbursement may sit in: issued in Ledger, manual or carried from the archive. */
export type WayInvoice = { contractId: string; month: string; number: string; source: "issued" | "imported" | "manual"; paidOn: string | null };

const monthText = (month: string) => `${month.slice(5, 7)}.${month.slice(0, 4)}`;
const dayText = (day: string) => day.split("-").reverse().join(".");
const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The way of a settled mark (earlier ones too): with an invoice — «в счёте», without — «отдельным платежом». */
export function wayOf(mark: CompensationMark): CompensationWay | null {
  return mark.state === "settled" ? mark.invoice ? "invoice" : "separate" : null;
}

/**
 * The invoice offered first: the one paid on the day of the mark; otherwise the latest invoice of a month not before the
 * expense's. Archive invoices count the same as Ledger's. `null` — the owner picks.
 */
export function suggestInvoice(invoices: readonly WayInvoice[], on: string, expenseDate: string): InvoiceLink | null {
  const order = (a: WayInvoice, b: WayInvoice) => a.month.localeCompare(b.month) || a.contractId.localeCompare(b.contractId);
  const pick = (row: WayInvoice | undefined) => row ? { contractId: row.contractId, month: row.month } : null;
  const paid = invoices.filter(row => row.paidOn === on).sort(order).at(-1);
  if (paid) return pick(paid);
  return pick(invoices.filter(row => row.month >= expenseDate.slice(0, 7)).sort(order).at(-1));
}

type ExpenseAmounts = { minor: string; currency: string; vat?: { baseMinor: string; vatMinor: string; businessPercent?: number } };

/** What a reimbursement apart from an invoice takes off the expense: its IRPF cost — the base when IVA is set apart (the
 * IVA is deducted), the business share when one is set — as the books count it. */
export function reductionOf(expense: ExpenseAmounts) {
  const vat = expense.currency === "EUR" && expense.vat && expense.vat.vatMinor !== "0" ? expense.vat : null;
  return businessShare(BigInt(vat ? vat.baseMinor : expense.minor), expense.vat?.businessPercent ?? null).toString();
}

/** What the row says about a settled mark: how the reimbursement counts and what it means for the tax. */
export function compensationNote(mark: CompensationMark, expense: ExpenseAmounts, number: string | null): string | null {
  if (mark.state !== "settled") return null;
  if (mark.invoice) return `в счёте${number ? ` № ${number}` : ""} за ${monthText(mark.invoice.month)} — расход вычитается, возмещение в доходе счёта`;
  return `отдельным платежом ${dayText(mark.settledOn)} — расход уменьшен на ${moneyText(reductionOf(expense), expense.currency)}`;
}

export const separateWarningText = "отдельного поступления не видно: возможно, возмещение в составе счёта";

/**
 * A warning, never a refusal: «отдельным платежом» with no incoming operation named, and none of the client's incoming
 * payments other than payments of its invoices (`clientPayments`, their days) within three days of the reimbursement.
 */
export function separateWarning(mark: CompensationMark, clientPayments: readonly string[]): string | null {
  if (mark.state !== "settled" || mark.invoice || mark.receipt) return null;
  const [from, to] = [shift(mark.settledOn, -3), shift(mark.settledOn, 3)];
  return clientPayments.some(day => day >= from && day <= to) ? null : separateWarningText;
}
