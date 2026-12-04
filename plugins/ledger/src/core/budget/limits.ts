// Limits of the budget as versions in time: a limit holds from its month until the next version, so a change from
// December leaves November as it was. Proposals come from the three full months before.
import type { Category } from "../personal/categories.ts";
import type { Region } from "../personal/summary.ts";
import { budgetCurrency, flowOf, shiftMonth, type BudgetOperation } from "./flows.ts";

export type LimitVersion = { region: Region; currency: string; category: string; from: string; minor: string | null };

/** The version in force in `month`: the latest with `from` not after it; `null` — no limit (never set, or taken away). */
export function versionFor(versions: readonly LimitVersion[], region: Region, currency: string, category: string, month: string) {
  let found: LimitVersion | null = null;
  for (const row of versions) {
    if (row.region !== region || row.currency !== currency || row.category !== category || row.from > month) continue;
    if (!found || row.from > found.from) found = row;
  }
  return found;
}

export const limitFor = (versions: readonly LimitVersion[], region: Region, currency: string, category: string, month: string) =>
  versionFor(versions, region, currency, category, month)?.minor ?? null;

/** Every category with a limit in force in `month`. */
export function limitsIn(versions: readonly LimitVersion[], region: Region, month: string) {
  const currency = budgetCurrency[region];
  const result = new Map<string, { minor: string; from: string }>();
  for (const category of new Set(versions.filter(row => row.region === region && row.currency === currency).map(row => row.category))) {
    const version = versionFor(versions, region, currency, category, month);
    if (version?.minor) result.set(category, { minor: version.minor, from: version.from });
  }
  return result;
}

/** Rounded up to 10 € or 1 000 ₽. */
export const proposalStep: Record<Region, bigint> = { ES: 1_000n, RU: 100_000n };

export type LimitProposal = { category: string; averageMinor: string; minor: string };

/**
 * «Предложить лимиты»: each expense category's average over the three full months before `month` (sum / 3, cut), rounded
 * up to the region's step. Categories without spending are not proposed. Nothing is saved.
 */
export function proposeLimits(input: { month: string; operations: readonly BudgetOperation[]; categories: readonly Category[];
  mandatoryRefs: ReadonlySet<string> }): Record<Region, LimitProposal[]> {
  const months = new Set([shiftMonth(input.month, -1), shiftMonth(input.month, -2), shiftMonth(input.month, -3)]);
  const types = new Map(input.categories.map(row => [row.id, row.type]));
  const sums: Record<Region, Map<string, bigint>> = { ES: new Map(), RU: new Map() };
  for (const row of input.operations) {
    if (!months.has(row.date.slice(0, 7))) continue;
    const flow = flowOf(row, types, input.mandatoryRefs);
    if (flow?.side !== "spend" || flow.category === null) continue;
    sums[row.region].set(flow.category, (sums[row.region].get(flow.category) ?? 0n) + flow.minor);
  }
  const list = (region: Region) => [...sums[region]].filter(([, sum]) => sum > 0n)
    .map(([category, sum]) => {
      const step = proposalStep[region];
      const rounded = (sum + 3n * step - 1n) / (3n * step) * step;
      return { category, averageMinor: (sum / 3n).toString(), minor: rounded.toString() };
    })
    .sort((a, b) => a.category.localeCompare(b.category));
  return { ES: list("ES"), RU: list("RU") };
}

/** Of the family's spending over the three full months before `month`, the whole percent without a category. */
export function uncategorizedShare(input: { month: string; operations: readonly BudgetOperation[]; categories: readonly Category[];
  mandatoryRefs: ReadonlySet<string> }): Record<Region, number> {
  const months = new Set([shiftMonth(input.month, -1), shiftMonth(input.month, -2), shiftMonth(input.month, -3)]);
  const types = new Map(input.categories.map(row => [row.id, row.type]));
  const totals: Record<Region, { all: bigint; loose: bigint }> = { ES: { all: 0n, loose: 0n }, RU: { all: 0n, loose: 0n } };
  for (const row of input.operations) {
    if (!months.has(row.date.slice(0, 7))) continue;
    const flow = flowOf(row, types, input.mandatoryRefs);
    if (flow?.side !== "spend") continue;
    totals[row.region].all += flow.minor;
    if (flow.category === null) totals[row.region].loose += flow.minor;
  }
  const percent = ({ all, loose }: { all: bigint; loose: bigint }) => all <= 0n || loose <= 0n ? 0 : Number(loose * 100n / all);
  return { ES: percent(totals.ES), RU: percent(totals.RU) };
}
