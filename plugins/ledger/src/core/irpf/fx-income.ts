// IRPF by devengo of invoices in another currency (fx income, slice 3; the owner's decision of 08.12.2026, the accountant
// not asked yet — questions 76–78): the invoice is income of its day in EUR at the owner's rate of that day; a payment in EUR of
// it adds «Курсовая разница» of its day — its euros (received and the bank's fee) against the invoice's EUR for the part it
// paid. A sale without a rate counts nothing, as before; so does its difference.
import { saleEuro } from "../spain-tax/sale-rate.ts";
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
  return kind === "non_eu" ? saleEuro(sale.minor, sale.fx) : null;
}

export function exchangeDifferences(sales: readonly VatSale[], payments: readonly ConvertedPayment[]): AccrualEntry[] {
  const rates = new Map<string, { fx: NonNullable<VatSale["fx"]>; number: string }>();
  for (const sale of sales) if (convertedSale(sale) !== null) rates.set(invoiceOf(sale.id), { fx: sale.fx!, number: sale.number });
  return payments.flatMap(payment => {
    const parts = [...payment.allocations.map(row => row.minor), ...payment.advanceMinor !== "0" ? [payment.advanceMinor] : []];
    const shares = euroShares(payment.bank, payment.netMinor, parts);
    return payment.allocations.flatMap((row, index) => {
      const invoice = rates.get(row.invoiceId);
      if (!invoice) return [];
      const difference = BigInt(shares[index].netMinor) + BigInt(shares[index].feeMinor) - BigInt(saleEuro(row.minor, invoice.fx));
      return difference === 0n ? [] : [{ id: `fxdiff:${payment.id}|${row.invoiceId}`, date: payment.date, minor: difference.toString(),
        description: `Курсовая разница · счёт № ${invoice.number}` }];
    });
  });
}

/**
 * The rule of income in another currency, as versions in time (the owner's decisions of 08.12.2026; the accountant not
 * asked yet — questions 76–78). A document or a payment takes the version in force on its own day: a later version starts on its
 * own day and leaves every day before it — and the filed and closed periods, which keep what they were filed and closed
 * with — as they are.
 */
export type FxIncomeRule = { id: string; from: string; source: string };
export const fxIncomeRules: readonly FxIncomeRule[] = [
  { id: "fx-income-1", from: "2026-01-01", source: "решение владельца 08.12.2026, ждёт бухгалтера (вопросы 76–78)" },
];
/** The version in force on a day; `null` — before the first. */
export const fxIncomeRuleOn = (day: string, rules: readonly FxIncomeRule[] = fxIncomeRules) => [...rules].reverse().find(rule => rule.from <= day) ?? null;

const dayText = (date: string) => date.split("-").reverse().join(".");
const grouped = (minor: bigint) => {
  const digits = minor.toString().padStart(3, "0");
  return `${digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, " ")},${digits.slice(-2)}`;
};

/**
 * By devengo, the invoices in another currency without the owner's rate: not in the income — said, one note an invoice,
 * never a silent zero (review 1, finding 2). The invoice's own parts only (a correction goes with its invoice's rate).
 */
export function missingRateNotes(sales: readonly { sale: VatSale; origin?: unknown }[], accrual: (year: number) => boolean) {
  const byInvoice = new Map<string, { year: number; number: string; currency: string; minor: bigint }>();
  for (const { sale, origin } of sales) {
    if (origin || sale.currency === "EUR" || convertedSale(sale) !== null || !accrual(Number(sale.date.slice(0, 4)))) continue;
    const key = invoiceOf(sale.id);
    const known = byInvoice.get(key) ?? { year: Number(sale.date.slice(0, 4)), number: sale.number, currency: sale.currency, minor: 0n };
    known.minor += BigInt(sale.minor);
    byInvoice.set(key, known);
  }
  return [...byInvoice.values()].sort((a, b) => a.number.localeCompare(b.number, "ru", { numeric: true })).map(row => ({ year: row.year,
    text: `Доход в валюте при начислении: нужна сумма в EUR — счёт ${row.number} (${grouped(row.minor)} ${row.currency}) без курса не учтён в доходе; задайте курс в карточке счёта.` }));
}
/** What a year's IRPF says of its income in another currency: the rule by criterion, its version and source. */
export function fxIncomeNote(rule: FxIncomeRule, criterion: "cash" | "accrual") {
  const what = criterion === "cash"
    ? "Доход в валюте по кассе: полученные EUR плюс комиссия банка, комиссия — расход дня оплаты."
    : "Доход в валюте при начислении: счёт по курсу владельца на день операции, «Курсовая разница» — в день оплаты.";
  return `${what} Правило ${rule.id} с ${dayText(rule.from)} — ${rule.source}.`;
}
