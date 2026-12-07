// The books' own IRPF income (K2a, review 1). Devengo (LIRPF art. 14.1.a): the taxable base of each invoice part on its own
// day. Collections (RIRPF art. 7.2.1º): each payment of the register carries the share of the invoice's base in what the
// client paid for it — gross of the bank's fee, which is a cost of its own; what is paid above the invoice is the client's
// money (an advance to set off or give back), no income. The retention goes with the base (devengo) or with each
// collection (AEAT format tipo, LSI.xlsx, row 26 of the notes).
import type { PaymentDocument, SaleDocument, SuplidoDocument } from "./documents.ts";
import { saleAmounts } from "./amounts.ts";

export type InvoiceTotals = { invoice: string; number: string; currency: string; baseMinor: bigint; totalMinor: bigint; retentionMinor: bigint;
  retentionRate: string | null };

/** Each invoice's taxable base and what the client owes on it now: base + IVA charged + suplidos − retention. */
export function invoiceTotals(sales: readonly SaleDocument[], suplidos: readonly SuplidoDocument[]) {
  const totals = new Map<string, InvoiceTotals>();
  const of = (invoice: string, number: string, currency: string) => {
    const known = totals.get(invoice) ?? { invoice, number, currency, baseMinor: 0n, totalMinor: 0n, retentionMinor: 0n, retentionRate: null };
    totals.set(invoice, known);
    return known;
  };
  for (const sale of sales) {
    const own = of(sale.invoice, sale.number, sale.currency);
    const amounts = saleAmounts(sale);
    own.baseMinor += BigInt(sale.baseMinor);
    // An invoice the books read as one sum (a month calculation, a MacTower one): the register's debt is that sum, so a
    // payment shares in it alone and money above it is the client's advance (K2b). A Ledger invoice: base, IVA, retention.
    const single = sale.invoice.startsWith("ledger:") || sale.invoice.startsWith("imported:");
    own.totalMinor += single ? BigInt(sale.baseMinor) : BigInt(sale.baseMinor) + BigInt(amounts.quotaMinor) - BigInt(sale.retention?.minor ?? "0");
    own.retentionMinor += BigInt(sale.retention?.minor ?? "0");
    if (sale.retention) own.retentionRate = sale.retention.rate;
  }
  for (const suplido of suplidos) of(suplido.invoice, suplido.number, suplido.currency).totalMinor += BigInt(suplido.minor);
  return totals;
}

export type Collection = { payment: PaymentDocument; invoice: InvoiceTotals; incomeMinor: string; withheldMinor: string };

/**
 * The income each payment carries: of the invoice's base, the share of what the client paid on it so far (net + fee) in
 * its total — counted on the running sum, so the shares add up to the base once the invoice is paid; above the total, none.
 */
export function collections(payments: readonly PaymentDocument[], totals: ReadonlyMap<string, InvoiceTotals>): Collection[] {
  const result: Collection[] = [];
  const byInvoice = new Map<string, PaymentDocument[]>();
  for (const payment of payments) byInvoice.set(payment.invoice, [...byInvoice.get(payment.invoice) ?? [], payment]);
  for (const [id, list] of byInvoice) {
    const invoice = totals.get(id);
    if (!invoice || invoice.totalMinor <= 0n) continue;
    let paid = 0n;
    let income = 0n;
    let withheld = 0n;
    for (const payment of [...list].sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key))) {
      paid += BigInt(payment.netMinor) + BigInt(payment.feeMinor);
      const covered = paid < 0n ? 0n : paid > invoice.totalMinor ? invoice.totalMinor : paid;
      const nextIncome = covered * invoice.baseMinor / invoice.totalMinor;
      const nextWithheld = covered * invoice.retentionMinor / invoice.totalMinor;
      // The payment that closes the invoice takes what is left, so no cent is lost to the division.
      const closing = covered === invoice.totalMinor;
      const own = (closing ? invoice.baseMinor : nextIncome) - income;
      const ownWithheld = (closing ? invoice.retentionMinor : nextWithheld) - withheld;
      income += own;
      withheld += ownWithheld;
      result.push({ payment, invoice, incomeMinor: own.toString(), withheldMinor: ownWithheld.toString() });
    }
  }
  return result.sort((a, b) => a.payment.date.localeCompare(b.payment.date) || a.payment.key.localeCompare(b.payment.key));
}
