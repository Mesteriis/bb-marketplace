// A month's totals: Spain and Russia apart, each currency apart, no conversion and no grand total.
import type { Category } from "./categories.ts";
import type { Sphere } from "./label.ts";

export type Region = "ES" | "RU";
/** Russia stands alone; every other account (BBVA, Revolut with its Lithuanian IBAN) serves life in Spain. */
export const regionOf = (country: string): Region => country === "RU" ? "RU" : "ES";

export type SummaryRow = { date: string; minor: string; currency: string; country: string; sphere: Sphere | string; category: string | null };
type Flow = { side: "income" | "expense"; minor: bigint };

const spheres = ["personal", "business", "employment"] as const;
const shiftMonth = (month: string, by: number) => {
  const [year, index] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, index - 1 + by, 1));
  return date.toISOString().slice(0, 7);
};

/** Expense: debits and credits in an expense category (a refund lowers it), debits without one; income: the rest. */
function flowOf(row: SummaryRow, types: ReadonlyMap<string, Category["type"]>): Flow | null {
  if (row.sphere === "transfer" || row.sphere === "excluded") return null;
  const minor = BigInt(row.minor);
  const type = row.category ? types.get(row.category) : undefined;
  const side = type ?? (minor < 0n ? "expense" : "income");
  return { side, minor: side === "expense" ? -minor : minor };
}

/** Hundredths of a percent, cut; no share of a side whose total is zero or below (refunds over purchases). */
const share = (part: bigint, whole: bigint) => whole <= 0n ? 0 : Math.round(Number(part * 10000n / whole)) / 100;

export function monthSummary(month: string, categories: readonly Category[], rows: readonly SummaryRow[]) {
  const types = new Map(categories.map(row => [row.id, row.type]));
  const months = [month, shiftMonth(month, -1), shiftMonth(month, -2), shiftMonth(month, -3)];
  type Totals = { income: bigint; expenses: bigint };
  const blank = (): Totals => ({ income: 0n, expenses: 0n });
  const buckets = new Map<string, {
    region: Region; currency: string; byMonth: Map<string, Totals>;
    categories: Map<string, { side: Flow["side"]; minor: bigint }>; spheres: Map<string, Totals & { seen: boolean }>;
  }>();
  for (const row of rows) {
    const period = row.date.slice(0, 7);
    if (!months.includes(period)) continue;
    const flow = flowOf(row, types);
    if (!flow) continue;
    const region = regionOf(row.country);
    const key = `${region}:${row.currency}`;
    const bucket = buckets.get(key) ?? { region, currency: row.currency, byMonth: new Map(), categories: new Map(), spheres: new Map() };
    buckets.set(key, bucket);
    const totals = bucket.byMonth.get(period) ?? blank();
    bucket.byMonth.set(period, totals);
    if (flow.side === "income") totals.income += flow.minor;
    else totals.expenses += flow.minor;
    if (period !== month) continue;
    const categoryKey = `${flow.side}:${row.category ?? ""}`;
    const entry = bucket.categories.get(categoryKey) ?? { side: flow.side, minor: 0n };
    entry.minor += flow.minor;
    bucket.categories.set(categoryKey, entry);
    const own = bucket.spheres.get(row.sphere) ?? { ...blank(), seen: true };
    if (flow.side === "income") own.income += flow.minor;
    else own.expenses += flow.minor;
    bucket.spheres.set(row.sphere, own);
  }

  const lines = (bucket: typeof buckets extends Map<string, infer T> ? T : never, side: Flow["side"], whole: bigint) =>
    [...bucket.categories].filter(([, entry]) => entry.side === side)
      .map(([key, entry]) => ({ category: key.slice(key.indexOf(":") + 1) || null, minor: entry.minor }))
      .sort((a, b) => (a.category === null ? 1 : 0) - (b.category === null ? 1 : 0)
        || (b.minor > a.minor ? 1 : b.minor < a.minor ? -1 : 0) || String(a.category).localeCompare(String(b.category)))
      .map(row => ({ category: row.category, minor: row.minor.toString(), sharePercent: share(row.minor, whole) }));

  const regions = (["ES", "RU"] as const).map(region => ({
    region,
    // A currency with operations in the month or the three before it: an empty month still compares.
    currencies: [...buckets.values()].filter(bucket => bucket.region === region)
      .sort((a, b) => a.currency.localeCompare(b.currency))
      .map(bucket => {
        const now = bucket.byMonth.get(month) ?? blank();
        const previous = bucket.byMonth.get(months[1]) ?? blank();
        const earlier = months.slice(1).map(period => bucket.byMonth.get(period) ?? blank());
        const average = (pick: (row: Totals) => bigint) => (earlier.reduce((sum, row) => sum + pick(row), 0n) / 3n).toString();
        return {
          currency: bucket.currency,
          incomeMinor: now.income.toString(), expensesMinor: now.expenses.toString(), netMinor: (now.income - now.expenses).toString(),
          expenses: lines(bucket, "expense", now.expenses), income: lines(bucket, "income", now.income),
          spheres: spheres.filter(name => bucket.spheres.has(name)).map(name => {
            const own = bucket.spheres.get(name)!;
            return { sphere: name, incomeMinor: own.income.toString(), expensesMinor: own.expenses.toString(),
              netMinor: (own.income - own.expenses).toString() };
          }),
          previous: { incomeMinor: previous.income.toString(), expensesMinor: previous.expenses.toString() },
          average: { incomeMinor: average(row => row.income), expensesMinor: average(row => row.expenses) },
        };
      }),
  }));
  return { month, regions };
}

export type MonthSummary = ReturnType<typeof monthSummary>;
