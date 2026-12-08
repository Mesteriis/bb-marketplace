// Invoices in a currency other than the region's enter the forecast of Spain in EUR at Ledger's last known rate (spec
// 2026-12-08-fx-income-design.md §3.4): the bank's rate of the latest receipt that paid that currency. The figure is an
// estimate and says so, with the rate and its day; with no rate known the invoice stays out — its debt is shown apart.
import { inEuro } from "../books/amounts.ts";
import type { ExpectedReceipt } from "./build.ts";

/** The last rate Ledger knows for a currency: EUR for one unit («0.9210») and the day of the receipt it came from. */
export type KnownRate = { rate: string; on: string };

const grouped = (minor: string) => {
  const digits = minor.padStart(3, "0");
  return `${digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, " ")},${digits.slice(-2)}`;
};
const dayText = (date: string) => date.split("-").reverse().join(".");

export function estimateInEuro(receipts: readonly ExpectedReceipt[], currency: string, known: KnownRate | null): ExpectedReceipt[] {
  if (!known) return [];
  return receipts.map(row => ({ date: row.date, minor: inEuro(row.minor, known.rate),
    label: `${row.label} — ${grouped(row.minor)} ${currency}, оценка по курсу ${known.rate.replace(".", ",")} от ${dayText(known.on)}` }));
}
