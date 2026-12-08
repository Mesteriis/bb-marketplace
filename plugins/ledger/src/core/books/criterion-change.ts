// K2b, stage 3, art. 7.4 RIRPF: on a change of the criterion of imputation «en ningún caso … que algún gasto o ingreso quede
// sin computar o que se impute nuevamente en otro ejercicio». The norm names the result, not the way: the calculation and
// the books count each year by its own criterion and the accountant is asked. What it does to an invoice is said, never
// changed: issued in a year by cash and paid in a year by devengo — counted in no year; the other way round — in both.
import { euro } from "../spain-tax/text.ts";
import type { BookSources } from "./documents.ts";
import { collections, invoiceTotals } from "./income.ts";

export type CriterionNote = { years: readonly [number, number]; text: string };

const dayText = (day: string) => day.split("-").reverse().join(".");

/** One note per invoice and kind, said in both years. Collections in EUR only (another currency is out of the books). */
export function criterionChangeNotes(sources: Pick<BookSources, "sales" | "suplidos" | "payments" | "criteria">): CriterionNote[] {
  const criterion = (year: number) => sources.criteria.get(year) ?? "cash";
  const issued = new Map<string, string>();
  for (const sale of sources.sales) if (!sale.origin && (!issued.has(sale.invoice) || sale.date < issued.get(sale.invoice)!)) issued.set(sale.invoice, sale.date);
  const found = new Map<string, { number: string; on: string; from: number; to: number; lost: boolean; minor: bigint }>();
  for (const row of collections(sources.payments, invoiceTotals(sources.sales, sources.suplidos))) {
    const on = issued.get(row.invoice.invoice);
    if (!on || row.payment.currency !== "EUR" || row.invoice.currency !== "EUR" || row.incomeMinor === "0") continue;
    const from = Number(on.slice(0, 4));
    const to = Number(row.payment.date.slice(0, 4));
    if (from === to || criterion(from) === criterion(to)) continue;
    const lost = criterion(from) === "cash";
    const key = `${row.invoice.invoice}\u0000${from}\u0000${to}`;
    const own = found.get(key) ?? { number: row.invoice.number, on, from, to, lost, minor: 0n };
    own.minor += BigInt(row.incomeMinor);
    found.set(key, own);
  }
  return [...found.values()].sort((a, b) => a.on.localeCompare(b.on) || a.number.localeCompare(b.number)).map(row => ({ years: [row.from, row.to] as const,
    text: `При смене критерия счёт № ${row.number} (${dayText(row.on)}, ${euro(row.minor.toString())}) ${row.lost
      ? `не учтён ни в одном году: выставлен в ${row.from} (по кассе), оплачен в ${row.to} (по начислению)`
      : `учтён в обоих годах: в ${row.from} по начислению, в ${row.to} по кассе`} — ст. 7.4 RIRPF, вопрос бухгалтеру.` }));
}
