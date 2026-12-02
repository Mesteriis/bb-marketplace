import type { Invoice } from "../import-plan.ts";
import type { BankOperation } from "./csv.ts";

export class ReconciliationError extends Error {}

export type { InvoiceKey, IssuedInvoiceSource } from "./invoice.ts";
export type InvoiceAmount = Pick<Invoice, "currency" | "minor">;
export type Payment = { netMinor: string; feeMinor: string };

export function invoiceBalance(invoice: InvoiceAmount, payments: readonly Payment[]) {
  let net = 0n;
  let fees = 0n;
  for (const payment of payments) {
    net += BigInt(payment.netMinor);
    fees += BigInt(payment.feeMinor);
  }
  return {
    currency: invoice.currency,
    totalMinor: invoice.minor,
    paidMinor: (net + fees).toString(),
    netMinor: net.toString(),
    feeMinor: fees.toString(),
    remainingMinor: (BigInt(invoice.minor) - net - fees).toString(),
  };
}

export const reconciliationReasons = ["bank_fee", "partial_payment", "partial_payment_with_fee"] as const;
export type ReconciliationReason = typeof reconciliationReasons[number] | null;

export function paymentReason(payment: Payment, balance: ReturnType<typeof invoiceBalance>): ReconciliationReason {
  const hasFee = BigInt(payment.feeMinor) > 0n;
  if (BigInt(balance.remainingMinor) > 0n) return hasFee ? "partial_payment_with_fee" : "partial_payment";
  return hasFee ? "bank_fee" : null;
}

export function paymentFor(operation: BankOperation, invoice: InvoiceAmount, payments: readonly Payment[], feeMinor: string) {
  if (typeof feeMinor !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(feeMinor)) {
    throw new ReconciliationError("Укажите сумму комиссии в минорных единицах.");
  }
  if (BigInt(operation.minor) <= 0n) {
    throw new ReconciliationError("Со счётом можно сверить только поступление.");
  }
  if (operation.currency !== invoice.currency) {
    throw new ReconciliationError("Валюта поступления отличается от валюты счёта.");
  }
  const payment = { netMinor: operation.minor, feeMinor };
  const balance = invoiceBalance(invoice, [...payments, payment]);
  if (BigInt(balance.remainingMinor) < 0n) {
    throw new ReconciliationError("Оплата с комиссией превышает остаток по счёту.");
  }
  return { payment, balance };
}
