// K2b, stage 1: the IRPF of a year by cash, read from the record books' lines — the same derivation that posts them
// (`buildBooks`), never a second rule. The calculation (`computeYear`) takes income, costs and depreciation from here for
// the years these books cover: open, by cash (stage 1) or by devengo (stage 3). A closed year keeps the calculation; a quarter
// whose 130 is filed keeps the cost rows it was filed with (`frozen`). Pure: no host code.
import type { QuarterQuota } from "./depreciation.ts";
import type { BookLine } from "./model.ts";

type Row = { account: string; accountTitle: string; id: string; date: string; description: string; minor: string };
export type BooksIrpf = {
  /** The years these books count the IRPF of (not closed, by cash or devengo); a closed one keeps the calculation. */
  covers(year: number): boolean;
  /** A day whose costs stay as its filed 130 has them (the quarter is filed). */
  frozen(date: string): boolean;
  /** Collections in EUR: the income by cash. */
  income: readonly Row[];
  /** Costs of the activity in EUR; a reimbursement by the client is negative. `unconfirmed` — a purchase whose IVA regime the
   *  owner did not give: 303 deducts it by the calculation's hint, so its IRPF cost stays the calculation's (no IVA twice). */
  expenses: readonly (Row & { reason: "expense" | "business" | "bank_fee"; unconfirmed?: true })[];
  /** Depreciation to a day: the closed quarters' quotas to it, and from today the running quarter's estimate. */
  depreciationThrough(date: string): bigint;
  /** The same per fixed asset (its id and title): the target's source rows. */
  depreciationRows(date: string): readonly { id: string; title: string; minor: bigint }[];
  /** Art. 7.4 RIRPF (K2b, stage 3): invoices a change of criterion leaves uncounted or counts twice, said in both years. */
  criterionNotes(year: number): readonly string[];
  /** Collections in another currency without a rate between two days: out of the books, counted apart. */
  foreignIncome(from: string, until: string): number;
};

const quarterKey = (date: string) => `${Number(date.slice(0, 4))}:${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`;
const reasonOf = (document: string) => document.startsWith("fee:") ? "bank_fee" as const : document.startsWith("cost:") ? "business" as const : "expense" as const;
/** A source row of the target: the books' document, its counterparty and the invoice's number the owner finds it by (K2b). */
const row = (line: BookLine, minor: string, date: string): Row => ({ account: "", accountTitle: "Книги учёта", id: line.document, date,
  description: line.number && !line.title.includes(line.number) ? `${line.title} · счёт № ${line.number}` : line.title, minor });

export function booksIrpf(input: { lines: readonly BookLine[]; running: readonly (Pick<QuarterQuota, "period" | "minor"> & { asset?: { id: string; title: string } })[]; today: string;
  criteria: ReadonlyMap<number, "accrual" | "cash">; closedYears: ReadonlySet<number>; filed130: ReadonlySet<string>;
  criterionNotes?: readonly { years: readonly [number, number]; text: string }[] }): BooksIrpf {
  const collected = (line: BookLine) => line.document.startsWith("income:") || line.document.startsWith("advance:");
  // By cash a collection (and an advance) is income; by devengo the sale itself (K2b, stage 3) — the derivation gives each
  // its IRPF part only in a year of its criterion.
  // FX income, slice 3: «Курсовая разница» of a payment in EUR of an invoice in another currency (by devengo) is income too
  // — above zero; below, a cost in the received book.
  const income = input.lines.filter(line => line.book === "issued" && (collected(line) || line.document.startsWith("sale:") || line.document.startsWith("fxdiff:")) && line.irpf)
    .map(line => row(line, line.irpf!.minor, line.irpf!.date));
  const foreign = input.lines.filter(line => line.book === "issued" && collected(line) && line.outside);
  const expenses = input.lines.filter(line => line.book === "received" && line.irpf)
    .map(line => ({ ...row(line, line.irpf!.minor, line.irpf!.date), reason: reasonOf(line.document),
      ...line.vat?.treatment === "unclassified" ? { unconfirmed: true as const } : {} }));
  // A quota line's document is `asset:<id>:<year>Q<quarter>`: the asset's id is all before the last part.
  const quotas = input.lines.filter(line => line.book === "assets" && line.irpf).map(line => ({ date: line.irpf!.date, minor: BigInt(line.irpf!.minor),
    asset: { id: line.document.slice("asset:".length, line.document.lastIndexOf(":")), title: line.title } }));
  const running = input.running.reduce((sum, quota) => sum + BigInt(quota.minor), 0n);
  const through = (date: string) => [...quotas.filter(quota => quota.date <= date && quota.date.slice(0, 4) === date.slice(0, 4)),
    ...date >= input.today && date.slice(0, 4) === input.today.slice(0, 4) ? input.running.map(quota => ({ minor: BigInt(quota.minor), asset: quota.asset ?? { id: "", title: "" } })) : []];
  return {
    covers: year => !input.closedYears.has(year),
    frozen: date => input.filed130.has(quarterKey(date)),
    income, expenses,
    depreciationThrough: date => through(date).reduce((sum, quota) => sum + quota.minor, 0n),
    depreciationRows(date) {
      const rows = new Map<string, { id: string; title: string; minor: bigint }>();
      for (const quota of through(date)) {
        const row = rows.get(quota.asset.id) ?? { id: quota.asset.id, title: quota.asset.title, minor: 0n };
        row.minor += quota.minor;
        rows.set(quota.asset.id, row);
      }
      return [...rows.values()].filter(row => row.minor !== 0n);
    },
    criterionNotes: year => (input.criterionNotes ?? []).filter(note => note.years.includes(year)).map(note => note.text),
    foreignIncome: (from, until) => foreign.filter(line => line.operationOn >= from && line.operationOn <= until).length,
  };
}
