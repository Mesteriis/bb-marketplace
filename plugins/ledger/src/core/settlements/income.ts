// Income of the activity from a client's payments of an invoice with Spanish IVA: the IVA collected is not income.
// Each payment carries its share of the base; the payment that closes the invoice takes what is left of the base, so
// the shares add up to the base exactly (rounding goes to the last payment).

export type IvaInvoice = { invoiceId: string; totalMinor: string; baseMinor: string };
/** One payment of an invoice: what the client paid into the bank (`netMinor`) and the bank's fee, in order. */
export type InvoicePayment = { operation: string; invoiceId: string; netMinor: string; feeMinor: string };

/** The base share of each payment, by operation key (summed when one receipt pays several invoices). */
export function incomeShares(invoices: readonly IvaInvoice[], payments: readonly InvoicePayment[]) {
  const shares = new Map<string, bigint>();
  for (const invoice of invoices) {
    const total = BigInt(invoice.totalMinor);
    const base = BigInt(invoice.baseMinor);
    if (total <= 0n || base >= total) continue;
    const own = payments.filter(payment => payment.invoiceId === invoice.invoiceId);
    const feeShare = own.reduce((sum, payment) => sum + BigInt(payment.feeMinor), 0n) * base / total;
    let paid = 0n;
    let given = 0n;
    for (const payment of own) {
      paid += BigInt(payment.netMinor) + BigInt(payment.feeMinor);
      const share = paid >= total ? base - feeShare - given : BigInt(payment.netMinor) * base / total;
      given += share;
      shares.set(payment.operation, (shares.get(payment.operation) ?? 0n) + share - BigInt(payment.netMinor));
    }
  }
  // The difference to the receipt: negative, the IVA part of what came in.
  return shares;
}
