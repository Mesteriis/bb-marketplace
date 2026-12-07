// Income of the activity from a client's payments of an invoice: the IVA collected is not income; a bank fee kept out of a
// payment and the client's IRPF retention are not less income (small slice 5). Each payment carries its share of the base
// by what it paid, fee included (the income is the whole contraprestación, art. 28.1 LIRPF → art. 10.3 LIS: «la base imponible
// se calculará … corrigiendo … el resultado contable»; the fee is an expense of its own, exempt from IVA — art. 20.Uno.18º
// LIVA); the payment that closes the invoice takes what is left of the base, so the shares add up to the base exactly
// (rounding goes to the last payment). A retention leaves the base above the sum to pay: its share is the base all the same
// (art. 99.5 LIRPF — «El perceptor de rentas sobre las que deba retenerse a cuenta de este impuesto computará aquéllas por la
// contraprestación íntegra devengada»; the retention itself is a payment on account of the tax, art. 99.2).

/** An invoice as its rectifying invoices left it: the sum to pay and its base (equal for an invoice without IVA or retention). */
export type IvaInvoice = { invoiceId: string; totalMinor: string; baseMinor: string };
/** One payment of an invoice: what the client paid into the bank (`netMinor`) and the bank's fee, in order. */
export type InvoicePayment = { operation: string; invoiceId: string; netMinor: string; feeMinor: string };

/** The base share of each payment, by operation key (summed when one receipt pays several invoices). */
export function incomeShares(invoices: readonly IvaInvoice[], payments: readonly InvoicePayment[]) {
  const shares = new Map<string, bigint>();
  for (const invoice of invoices) {
    const total = BigInt(invoice.totalMinor);
    const base = BigInt(invoice.baseMinor);
    const own = payments.filter(payment => payment.invoiceId === invoice.invoiceId);
    // Neither IVA nor a retention nor a fee: what came in is the income, as it is.
    if (total <= 0n || (base === total && own.every(payment => BigInt(payment.feeMinor) === 0n))) continue;
    let paid = 0n;
    let given = 0n;
    for (const payment of own) {
      const gross = BigInt(payment.netMinor) + BigInt(payment.feeMinor);
      paid += gross;
      const share = paid >= total ? base - given : gross * base / total;
      given += share;
      shares.set(payment.operation, (shares.get(payment.operation) ?? 0n) + share - BigInt(payment.netMinor));
    }
  }
  // The difference to the receipt: negative, the IVA part of what came in; positive, the fee and the retention it carries.
  return shares;
}
