// IRPF by devengo of invoices in another currency (fx income, slice 3; the owner's decision of 08.12.2026, the accountant
// not asked yet — PBA 76–78): the invoice is income of its day in EUR at the owner's rate of that day; a payment in EUR of
// it adds «Курсовая разница» of its day — its euros (received and the bank's fee) against the invoice's EUR for the part it
// paid. A sale without a rate counts nothing, as before; so does its difference.
import { inEuro } from "../books/amounts.ts";
import { clientTreatment } from "../spain-tax/clients.ts";
import type { VatSale } from "../spain-tax/quarter.ts";
import { euroShares, type BankSide } from "../settlements/payment.ts";

export type ConvertedPayment = { id: string; date: string; netMinor: string; advanceMinor: string; bank: BankSide;
  allocations: readonly { invoiceId: string; minor: string }[] };
export type AccrualEntry = { id: string; date: string; minor: string; description: string };

/** The Ledger invoice a sale part comes from: its catalog id `manual:<id>`, the part's id without `:<line>…`. */
const invoiceOf = (saleId: string) => saleId.split(":").slice(0, 2).join(":");

/** The sale in EUR at its rate, when it is outside the EU and has one; `null` — not counted. */
export function convertedSale(sale: VatSale): string | null {
  if (sale.currency === "EUR" || !sale.fx) return null;
  const kind = sale.treatment ?? (sale.client ? clientTreatment(sale.client).kind : "unknown");
  return kind === "non_eu" ? inEuro(sale.minor, sale.fx.rate) : null;
}

export function exchangeDifferences(sales: readonly VatSale[], payments: readonly ConvertedPayment[]): AccrualEntry[] {
  const rates = new Map<string, { rate: string; number: string }>();
  for (const sale of sales) if (convertedSale(sale) !== null) rates.set(invoiceOf(sale.id), { rate: sale.fx!.rate, number: sale.number });
  return payments.flatMap(payment => {
    const parts = [...payment.allocations.map(row => row.minor), ...payment.advanceMinor !== "0" ? [payment.advanceMinor] : []];
    const shares = euroShares(payment.bank, payment.netMinor, parts);
    return payment.allocations.flatMap((row, index) => {
      const invoice = rates.get(row.invoiceId);
      if (!invoice) return [];
      const difference = BigInt(shares[index].netMinor) + BigInt(shares[index].feeMinor) - BigInt(inEuro(row.minor, invoice.rate));
      return difference === 0n ? [] : [{ id: `fxdiff:${payment.id}|${row.invoiceId}`, date: payment.date, minor: difference.toString(),
        description: `Курсовая разница · счёт № ${invoice.number}` }];
    });
  });
}
