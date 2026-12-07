// K2b, stage 1: the IRPF of a year by cash, read from the record books' lines — the same derivation that posts them
// (`buildBooks`), never a second rule. The calculation (`computeYear`) takes income, costs and depreciation from here for
// the years these books cover: by cash and open. A year by devengo, or closed, keeps the calculation as it was; a quarter
// whose 130 is filed keeps the cost rows it was filed with (`frozen`). Pure: no host code.
import type { QuarterQuota } from "./depreciation.ts";
import type { BookLine } from "./model.ts";

type Row = { account: string; accountTitle: string; id: string; date: string; description: string; minor: string };
export type BooksIrpf = {
  /** The years these books count the IRPF of (by cash, not closed); any other keeps the calculation. */
  covers(year: number): boolean;
  /** A day whose costs stay as its filed 130 has them (the quarter is filed). */
  frozen(date: string): boolean;
  /** Collections in EUR: the income by cash. */
  income: readonly Row[];
  /** Costs of the activity in EUR; a reimbursement by the client is negative. */
  expenses: readonly (Row & { reason: "expense" | "business" | "bank_fee" })[];
  /** Depreciation to a day: the closed quarters' quotas to it, and from today the running quarter's estimate. */
  depreciationThrough(date: string): bigint;
  /** Collections in another currency without a rate between two days: out of the books, counted apart. */
  foreignIncome(from: string, until: string): number;
};

const quarterKey = (date: string) => `${Number(date.slice(0, 4))}:${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`;
const reasonOf = (document: string) => document.startsWith("fee:") ? "bank_fee" as const : document.startsWith("cost:") ? "business" as const : "expense" as const;
const row = (line: BookLine, minor: string, date: string): Row => ({ account: "", accountTitle: "Книги учёта", id: line.document, date,
  description: line.title, minor });

export function booksIrpf(input: { lines: readonly BookLine[]; running: readonly Pick<QuarterQuota, "period" | "minor">[]; today: string;
  criteria: ReadonlyMap<number, "accrual" | "cash">; closedYears: ReadonlySet<number>; filed130: ReadonlySet<string> }): BooksIrpf {
  const income = input.lines.filter(line => line.book === "issued" && line.document.startsWith("income:") && line.irpf)
    .map(line => row(line, line.irpf!.minor, line.irpf!.date));
  const foreign = input.lines.filter(line => line.book === "issued" && line.document.startsWith("income:") && line.outside);
  const expenses = input.lines.filter(line => line.book === "received" && line.irpf)
    .map(line => ({ ...row(line, line.irpf!.minor, line.irpf!.date), reason: reasonOf(line.document) }));
  const quotas = input.lines.filter(line => line.book === "assets" && line.irpf).map(line => ({ date: line.irpf!.date, minor: BigInt(line.irpf!.minor) }));
  const running = input.running.reduce((sum, quota) => sum + BigInt(quota.minor), 0n);
  return {
    covers: year => input.criteria.get(year) !== "accrual" && !input.closedYears.has(year),
    frozen: date => input.filed130.has(quarterKey(date)),
    income, expenses,
    depreciationThrough: date => quotas.filter(quota => quota.date <= date && quota.date.slice(0, 4) === date.slice(0, 4))
      .reduce((sum, quota) => sum + quota.minor, 0n) + (date >= input.today && date.slice(0, 4) === input.today.slice(0, 4) ? running : 0n),
    foreignIncome: (from, until) => foreign.filter(line => line.operationOn >= from && line.operationOn <= until).length,
  };
}
