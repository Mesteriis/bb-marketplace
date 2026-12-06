// The family budget of a month: limits against the month's spending by category, the pace to today, what is outside
// the plan, the autónomo apart, the mandatory payments and what stays free. Spain (EUR) and Russia (RUB) apart.
import type { Category } from "../personal/categories.ts";
import type { Region } from "../personal/summary.ts";
import { budgetCurrency, daysIn, flowOf, shiftMonth, type BudgetOperation } from "./flows.ts";
import { limitsIn, type LimitVersion } from "./limits.ts";
import { sumInCurrency } from "../money.ts";
import { inRegionCurrency, type MandatoryMonth, type MandatoryRegion } from "./mandatory.ts";

export type { BudgetOperation };

export type CategoryBudget = {
  category: string; limitMinor: string; limitFrom: string; factMinor: string;
  /** Limit − fact, with its sign: below zero the limit is spent over. */
  leftMinor: string;
  /** «К этому дню ожидалось»: the limit × day / days of the month, cut. */
  expectedToDateMinor: string;
  /** Fact over what was expected by today; 0 when on pace. */
  paceOverMinor: string;
  over: boolean;
};
export type RegionBudget = {
  region: Region; currency: string;
  /** The day of the month the pace counts to: the whole month when past, 0 when ahead. */
  day: number; days: number;
  categories: CategoryBudget[];
  /** Spending in categories without a limit and without a category. */
  outsidePlan: { minor: string; rows: { category: string | null; minor: string }[] };
  /** Debits without a category: the budget cannot see them until the owner labels them. */
  uncategorized: { minor: string; count: number };
  /** The autónomo's spending: outside the family budget, shown apart. */
  autonomo: { minor: string; count: number };
  /** Income of any sphere so far, and the average of the three full months before. */
  income: { actualMinor: string; expectedMinor: string };
  mandatory: MandatoryRegion;
  budgetMinor: string; spentMinor: string;
  /** Mandatory payments paid + spent in categories with a limit + outside the plan. */
  totalSpentMinor: string;
  /**
   * The family's free money: income (the larger of expected and actual, any sphere) − mandatory payments (without the tax
   * deadlines when a tax reserve is given) − Σ max(limit, fact) − outside the plan − the autónomo's spending − the month's
   * tax reserve («отложить на налоги»). Below zero — «не хватает».
   */
  freeMinor: string;
  /** Each term of `freeMinor` with its sign, in the order shown. */
  freeLines: { key: "income" | "mandatory" | "budget" | "outside" | "autonomo" | "taxes"; label: string; minor: string }[];
};
export type BudgetMonth = Record<Region, RegionBudget>;

const max = (a: bigint, b: bigint) => a > b ? a : b;

export function budgetMonth(input: {
  month: string; today: string; categories: readonly Category[]; operations: readonly BudgetOperation[];
  limits: readonly LimitVersion[]; mandatory: MandatoryMonth; mandatoryRefs: ReadonlySet<string>;
  /** «Отложить на налоги» of the month (the tax target's set-aside, Spain): it replaces the tax deadlines in the free money. */
  taxReserve?: Partial<Record<Region, string>>;
  /** Cash deposits waiting for the owner's word: out of income and spending until then. */
  waitingRefs?: ReadonlySet<string>;
}): BudgetMonth {
  const { month } = input;
  const types = new Map(input.categories.map(row => [row.id, row.type]));
  const earlier = new Set([shiftMonth(month, -1), shiftMonth(month, -2), shiftMonth(month, -3)]);
  // `autonomoMandatory` — the autónomo's charges of mandatory payments: shown as the autónomo's, already in the mandatory block.
  type Acc = { spend: Map<string | null, bigint>; loose: number; autonomo: bigint; autonomoCount: number; autonomoMandatory: bigint; income: bigint;
    earlierIncome: bigint };
  const acc: Record<Region, Acc> = {
    ES: { spend: new Map(), loose: 0, autonomo: 0n, autonomoCount: 0, autonomoMandatory: 0n, income: 0n, earlierIncome: 0n },
    RU: { spend: new Map(), loose: 0, autonomo: 0n, autonomoCount: 0, autonomoMandatory: 0n, income: 0n, earlierIncome: 0n },
  };
  for (const row of input.operations) {
    const period = row.date.slice(0, 7);
    const current = period === month;
    if (!current && !earlier.has(period)) continue;
    const flow = flowOf(row, types, input.mandatoryRefs, input.waitingRefs);
    if (!flow) continue;
    const own = acc[row.region];
    if (flow.side === "income") {
      if (current) own.income += flow.minor;
      else own.earlierIncome += flow.minor;
      continue;
    }
    if (!current) continue;
    if (flow.side === "autonomo") {
      own.autonomo += flow.minor;
      own.autonomoCount++;
      if (input.mandatoryRefs.has(JSON.stringify([row.account, row.id]))) own.autonomoMandatory += flow.minor;
      continue;
    }
    own.spend.set(flow.category, (own.spend.get(flow.category) ?? 0n) + flow.minor);
    if (flow.category === null) own.loose++;
  }
  const days = daysIn(month);
  const todayMonth = input.today.slice(0, 7);
  const day = month < todayMonth ? days : month > todayMonth ? 0 : Number(input.today.slice(8, 10));
  const order = new Map(input.categories.map((row, index) => [row.id, index]));

  const region = (name: Region): RegionBudget => {
    const own = acc[name];
    const limits = limitsIn(input.limits, name, month);
    const categories = [...limits].map(([category, limit]) => {
      const plan = BigInt(limit.minor);
      const fact = own.spend.get(category) ?? 0n;
      const expected = plan * BigInt(day) / BigInt(days);
      return { category, limitMinor: limit.minor, limitFrom: limit.from, factMinor: fact.toString(), leftMinor: (plan - fact).toString(),
        expectedToDateMinor: expected.toString(), paceOverMinor: max(0n, fact - expected).toString(), over: fact > plan };
    }).sort((a, b) => (order.get(a.category) ?? 1e9) - (order.get(b.category) ?? 1e9) || a.category.localeCompare(b.category));
    const outside = [...own.spend].filter(([category]) => category === null || !limits.has(category))
      .sort(([a, x], [b, y]) => (a === null ? 1 : 0) - (b === null ? 1 : 0) || (y > x ? 1 : y < x ? -1 : 0) || String(a).localeCompare(String(b)));
    const outsideMinor = outside.reduce((sum, [, value]) => sum + value, 0n);
    const planned = categories.reduce((sum, row) => sum + max(BigInt(row.limitMinor), BigInt(row.factMinor)), 0n);
    const budget = categories.reduce((sum, row) => sum + BigInt(row.limitMinor), 0n);
    const spent = categories.reduce((sum, row) => sum + BigInt(row.factMinor), 0n) + outsideMinor;
    const expectedIncome = own.earlierIncome / 3n;
    const mandatory = input.mandatory[name];
    const reserve = input.taxReserve?.[name];
    // Only the rows in the region's currency: a mandatory payment in another currency is shown apart, never subtracted here.
    const mandatoryTerm = sumInCurrency(mandatory.rows.filter(inRegionCurrency(name))
      .filter(row => !(reserve !== undefined && row.kind === "tax")), budgetCurrency[name]);
    const income = max(expectedIncome, own.income);
    const freeLines: RegionBudget["freeLines"] = [
      { key: "income", label: "Поступления", minor: income.toString() },
      { key: "mandatory", label: reserve !== undefined ? "Обязательные без налогов" : "Обязательные", minor: (-mandatoryTerm).toString() },
      { key: "budget", label: "Бюджет по лимитам", minor: (-planned).toString() },
      { key: "outside", label: "Вне плана", minor: (-outsideMinor).toString() },
      // One bank charge counts once: a mandatory payment of the autónomo is already in «Обязательные».
      { key: "autonomo", label: own.autonomoMandatory ? "Расходы autónomo без обязательных" : "Расходы autónomo",
        minor: (-(own.autonomo - own.autonomoMandatory)).toString() },
      ...reserve !== undefined ? [{ key: "taxes" as const, label: "Отложить на налоги", minor: (-BigInt(reserve)).toString() }] : [],
    ];
    const free = freeLines.reduce((sum, line) => sum + BigInt(line.minor), 0n);
    return {
      region: name, currency: budgetCurrency[name], day, days, categories,
      outsidePlan: { minor: outsideMinor.toString(), rows: outside.map(([category, value]) => ({ category, minor: value.toString() })) },
      uncategorized: { minor: (own.spend.get(null) ?? 0n).toString(), count: own.loose },
      autonomo: { minor: own.autonomo.toString(), count: own.autonomoCount },
      income: { actualMinor: own.income.toString(), expectedMinor: expectedIncome.toString() },
      mandatory, budgetMinor: budget.toString(), spentMinor: spent.toString(),
      totalSpentMinor: (spent + BigInt(mandatory.paidMinor)).toString(), freeMinor: free.toString(), freeLines,
    };
  };
  return { ES: region("ES"), RU: region("RU") };
}
