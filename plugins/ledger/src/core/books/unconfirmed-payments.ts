// By cash («cobros y pagos», RIRPF art. 7.2; tax audit item 3) a Ledger expense is a cost of the day its linked bank debit
// paid it. An expense — or the part of one — no debit paid stays on its invoice's day: the owner marks every expense spent,
// so it is never dropped, but its day of payment is not confirmed by a statement. The year's target says how many and how
// much, by quarter. Pure: from the books' own lines.
import { euro, romanQuarter } from "../spain-tax/text.ts";
import type { BookSources } from "./documents.ts";
import type { BookLine } from "./model.ts";

export function unconfirmedPaymentNotes(sources: Pick<BookSources, "purchases" | "criteria">, lines: readonly BookLine[]) {
  const cash = (date: string) => (sources.criteria.get(Number(date.slice(0, 4))) ?? "cash") === "cash";
  const unlinked = new Set(sources.purchases.filter(row => row.kind === "expense" && !row.paid && cash(row.date)).map(row => row.key));
  const open = lines.filter(line => line.book === "received" && line.irpf && BigInt(line.irpf.minor) > 0n
    && (line.document.startsWith("unpaid:") || unlinked.has(line.document)));
  const years = new Map<number, Map<number, { count: number; minor: bigint }>>();
  for (const line of open) {
    const year = Number(line.irpf!.date.slice(0, 4));
    const quarter = Math.floor((Number(line.irpf!.date.slice(5, 7)) - 1) / 3) + 1;
    const quarters = years.get(year) ?? new Map<number, { count: number; minor: bigint }>();
    const sum = quarters.get(quarter) ?? { count: 0, minor: 0n };
    quarters.set(quarter, { count: sum.count + 1, minor: sum.minor + BigInt(line.irpf!.minor) });
    years.set(year, quarters);
  }
  return [...years].sort(([a], [b]) => a - b).map(([year, quarters]) => {
    const rows = [...quarters].sort(([a], [b]) => a - b);
    const count = rows.reduce((total, [, row]) => total + row.count, 0);
    const minor = rows.reduce((total, [, row]) => total + row.minor, 0n);
    const parts = rows.map(([quarter, row]) => `${romanQuarter[quarter - 1]} квартал — ${row.count} на ${euro(row.minor.toString())}`).join("; ");
    return { years: [year, year] as [number, number], text: `Кассовый критерий ${year}: расходов без привязанного списания — ${count} на ${euro(minor.toString())} `
      + `(${parts}): дата оплаты не подтверждена выпиской, расход взят по дате счёта.` };
  });
}
