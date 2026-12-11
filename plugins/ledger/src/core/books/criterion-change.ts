// K2b, stage 3, art. 7.4 RIRPF: on a change of the criterion of imputation «en ningún caso … que algún gasto o ingreso quede
// sin computar o que se impute nuevamente en otro ejercicio». The norm names the result, not the way: the calculation and
// the books count each year by its own criterion. Issued in a year by devengo and paid in a year by cash, the invoice is
// counted once, in the year of devengo (old tails of the tax audit, move 3; `buildBooks`), and said; issued in a year by
// cash and paid in a year by devengo it is counted in no year — said, never changed, the accountant is asked.
import { euro } from "../spain-tax/text.ts";
import type { BookSources } from "./documents.ts";
import { collections, invoiceTotals } from "./income.ts";

export type CriterionNote = { years: readonly [number, number]; text: string };

const dayText = (day: string) => day.split("-").reverse().join(".");

/** One note per invoice and kind, said in both years. Collections in EUR only (another currency is out of the books). */
export function criterionChangeNotes(sources: Pick<BookSources, "sales" | "suplidos" | "payments" | "criteria" | "advances" | "offsets">): CriterionNote[] {
  const criterion = (year: number) => sources.criteria.get(year) ?? "cash";
  const issued = new Map<string, string>();
  for (const sale of sources.sales) if (!sale.origin && (!issued.has(sale.invoice) || sale.date < issued.get(sale.invoice)!)) issued.set(sale.invoice, sale.date);
  const found = new Map<string, { number: string; on: string; from: number; to: number; lost: boolean; minor: bigint; withheld: bigint }>();
  for (const row of collections(sources.payments, invoiceTotals(sources.sales, sources.suplidos))) {
    const on = issued.get(row.invoice.invoice);
    if (!on || row.payment.currency !== "EUR" || row.invoice.currency !== "EUR" || row.incomeMinor === "0") continue;
    const from = Number(on.slice(0, 4));
    const to = Number(row.payment.date.slice(0, 4));
    if (from === to || criterion(from) === criterion(to)) continue;
    const lost = criterion(from) === "cash";
    const key = `${row.invoice.invoice}\u0000${from}\u0000${to}`;
    const own = found.get(key) ?? { number: row.invoice.number, on, from, to, lost, minor: 0n, withheld: 0n };
    own.minor += BigInt(row.incomeMinor);
    own.withheld += BigInt(row.withheldMinor);
    found.set(key, own);
  }
  const invoices = [...found.values()].sort((a, b) => a.on.localeCompare(b.on) || a.number.localeCompare(b.number)).map(row => ({ years: [row.from, row.to] as const,
    text: `При смене критерия счёт № ${row.number} (${dayText(row.on)}, ${euro(row.minor.toString())}) ${row.lost
      ? `не учтён ни в одном году: выставлен в ${row.from} (по кассе), оплачен в ${row.to} (по начислению)`
      : `учтён один раз — в ${row.from} по начислению; оплата в ${row.to} (по кассе) доходом не считается`}${withheldText(row)} — ст. 7.4 RIRPF${row.lost ? ", вопрос бухгалтеру" : ""}.` }));
  return [...invoices, ...advanceNotes(sources, issued, criterion)];
}

/** The retention goes with the income in the books' column «Удержано IRPF» (small slice 8, item 4): said with it, never
 *  applied — model 100's withholdings are the owner's line. */
const withheldText = (row: { withheld: bigint; lost: boolean; from: number }) => row.withheld === 0n ? ""
  : row.lost ? `; удержание IRPF ${euro(row.withheld.toString())} в книге не показано ни в одном году так же` : `; удержание IRPF ${euro(row.withheld.toString())} — в ${row.from}, с доходом`;

/**
 * The client's advance (small slice 8, item 3; review of K2b stage 3, finding 2): by cash it is income on receipt, by
 * devengo the invoice it is set off against is. Received in a year by cash and set off against an invoice of a year by
 * devengo — counted in both; received by devengo and set off against an invoice of a year by cash — in neither (the set-off
 * is no receipt). The set-offs draw on the contract's advances in the order they came in; the income is the invoice's base
 * share of what was set off.
 */
function advanceNotes(sources: Pick<BookSources, "sales" | "suplidos" | "advances" | "offsets">, issued: ReadonlyMap<string, string>,
  criterion: (year: number) => "accrual" | "cash"): CriterionNote[] {
  const totals = invoiceTotals(sources.sales, sources.suplidos);
  const lots = new Map<string, { date: string; left: bigint; minor: bigint }[]>();
  for (const advance of [...sources.advances].sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key))) {
    const pool = advance.key.split("|").slice(1).join("|");
    if (!pool || advance.currency !== "EUR" || BigInt(advance.minor) <= 0n) continue;
    lots.set(pool, [...lots.get(pool) ?? [], { date: advance.date, left: BigInt(advance.minor), minor: BigInt(advance.minor) }]);
  }
  const notes: { on: string; years: readonly [number, number]; text: string }[] = [];
  for (const offset of [...sources.offsets ?? []].sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key))) {
    const invoice = totals.get(offset.invoice);
    const on = issued.get(offset.invoice);
    if (!invoice || !on || invoice.totalMinor <= 0n || invoice.currency !== "EUR") continue;
    let rest = BigInt(offset.minor);
    for (const lot of lots.get(offset.pool) ?? []) {
      if (rest <= 0n) break;
      const taken = lot.left < rest ? lot.left : rest;
      if (taken <= 0n) continue;
      lot.left -= taken;
      rest -= taken;
      const received = Number(lot.date.slice(0, 4));
      // The year the set-off counts in is the invoice's (review of small slice 8, finding 2): by devengo its own year; by
      // cash the set-off is no receipt, so it counts in no year — the invoice's year names where it would have.
      const counted = Number(on.slice(0, 4));
      if (received === counted || criterion(received) === criterion(counted)) continue;
      const income = euro((taken * invoice.baseMinor / invoice.totalMinor).toString());
      const head = `При смене критерия аванс клиента от ${dayText(lot.date)} (${euro(lot.minor.toString())}), зачтённый ${dayText(offset.date)} в счёт № ${invoice.number} (доход ${income}), `;
      notes.push({ on: offset.date, years: [received, counted] as const, text: head + (criterion(received) === "cash"
        ? `учтён в обоих годах: в ${received} по кассе — при получении, в ${counted} по начислению — по счёту`
        : `не учтён ни в одном году: в ${received} по начислению аванс — не доход, в ${counted} по кассе зачёт — не поступление`)
        + " — ст. 7.4 RIRPF, вопрос бухгалтеру." });
    }
  }
  return notes.sort((a, b) => a.on.localeCompare(b.on)).map(({ years, text }) => ({ years, text }));
}
