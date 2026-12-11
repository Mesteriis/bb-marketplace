// What the form «Компенсировано» shows (small slice 19): the incoming operations near the day of the reimbursement and
// how an invoice of the client is named. Pure, no host code.
import type { InvoiceLink } from "../../core/expenses/compensation.ts";
import { suggestInvoice } from "../../core/expenses/compensation-way.ts";
import type { CompensationInvoice, CompensationReceipt } from "../../core/expenses/marks-contract.ts";

const days = (from: string, to: string) => Math.abs(Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
const dayText = (day: string) => day.split("-").reverse().join(".");

/** The incoming operations within a week of the day, the nearest first. */
export function receiptsNear(receipts: readonly CompensationReceipt[], on: string, within = 7) {
  return receipts.filter(row => days(row.date, on) <= within)
    .sort((a, b) => days(a.date, on) - days(b.date, on) || a.date.localeCompare(b.date) || a.operationId.localeCompare(b.operationId));
}

export function invoiceLabel(invoice: CompensationInvoice) {
  return [`№ ${invoice.number} за ${invoice.month.slice(5, 7)}.${invoice.month.slice(0, 4)}`, ...invoice.source === "imported" ? ["из архива"] : [],
    invoice.paidOn ? `оплачен ${dayText(invoice.paidOn)}` : "не оплачен"].join(" · ");
}

export const invoiceKey = (link: { contractId: string; month: string }) => JSON.stringify([link.contractId, link.month]);

/**
 * The invoice the form shows chosen (review of small slice 19): the owner's pick; else the one already holding the expense;
 * else `suggestInvoice` for the day; "" — the owner picks.
 */
export function initialInvoice(input: { invoices: readonly CompensationInvoice[]; held: InvoiceLink | null; on: string | undefined;
  expenseDate: string; picked: string | undefined }) {
  if (input.picked !== undefined) return input.picked;
  const suggested = input.held ?? (input.on ? suggestInvoice(input.invoices.map(item => ({ ...item })), input.on, input.expenseDate) : null);
  return suggested ? invoiceKey(suggested) : "";
}
