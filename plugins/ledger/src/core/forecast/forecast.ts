// The 12-month forecast of one region in its own currency: the month's start, receipts, mandatory payments, taxes, budget
// and goal contributions give its end; months below zero or below the cushion are marked. Every figure keeps its
// sources. A «что если» scenario changes a copy of the input and is never saved.
import { goalCurrency } from "../goals/model.ts";

export type Region = "ES" | "RU";
export type ForecastSource = { label: string; minor: string };
export type ForecastTerm = { minor: string; sources: ForecastSource[] };
export type ForecastMonthInput = {
  month: string;
  /** `null` — no source of receipts («нет данных»), never 0. */
  income: ForecastTerm | null;
  mandatory: ForecastTerm; taxes: ForecastTerm;
  /** `byAverage` — the month has no limits: the average spending of three full months. */
  budget: ForecastTerm & { byAverage: boolean; missing?: boolean };
  /**
   * «Обмен валюты» in the region's currency, signed: rubles leaving Russia (−), euros coming to Spain (+). Not income or
   * spending, but the region's balance moves; `null` — none. Currencies are never converted.
   */
  exchange?: (ForecastTerm & { byAverage: boolean }) | null;
  /** Tax deadlines of the month left out: no estimate to count from (shown, never 0 by silence). */
  taxesMissing?: string[];
};
/** A goal's monthly contribution up to its deadline's month and its sum left. */
export type GoalPlan = { id: string; title: string; minor: string; lastMonth: string | null; leftMinor: string | null; savedMinor: string | null };
export type ForecastScenario = {
  region: Region;
  /** Receipts from `from` on change by `percent` or by `minor` (signed). */
  income: { from: string; percent: number | null; minor: string | null } | null;
  oneOff: { month: string; minor: string; label: string } | null;
  /** Another monthly contribution to a goal (0 — none). */
  goal: { id: string; minor: string } | null;
  /** An exchange a month, each region in its own currency: rubles leaving Russia, euros coming to Spain (no rate). */
  exchange?: { RU: string | null; ES: string | null } | null;
};
export type ForecastRow = {
  month: string; startMinor: string | null; incomeMinor: string | null; incomeMissing: boolean;
  mandatoryMinor: string; taxesMinor: string; budgetMinor: string; budgetByAverage: boolean;
  /** No limits and no spending history: «нет данных». */
  budgetMissing: boolean; goalsMinor: string; oneOffMinor: string;
  /** Signed; `null` — no exchange this month. */
  exchangeMinor: string | null; exchangeByAverage: boolean;
  /** Labels of tax deadlines not counted (no estimate). */
  taxesMissing: string[];
  endMinor: string | null; negative: boolean; belowCushion: boolean;
  sources: { income: ForecastSource[]; mandatory: ForecastSource[]; taxes: ForecastSource[]; budget: ForecastSource[]; goals: ForecastSource[];
    oneOff: ForecastSource[]; exchange: ForecastSource[] };
};
export type RegionForecast = {
  region: Region; currency: string;
  opening: { minor: string | null; lines: ForecastSource[] };
  cushionMinor: string | null;
  rows: ForecastRow[];
  /** The first month whose end is below zero (only while the balance is known). */
  firstDip: { month: string; endMinor: string } | null;
  /** The first month without a source of receipts: from it on the balance is not counted («нет данных»). */
  incomeGap: string | null;
};
export type RegionForecastInput = {
  region: Region; opening: { minor: string | null; lines: ForecastSource[] }; months: readonly ForecastMonthInput[];
  goals: readonly GoalPlan[]; cushionMinor: string | null;
};

const sumOf = (sources: readonly ForecastSource[]) => sources.reduce((sum, row) => sum + BigInt(row.minor), 0n);
/** Percent of an amount, half away from zero to the minor unit. */
function percentOf(minor: bigint, percent: number) {
  const value = minor * BigInt(percent);
  const half = value < 0n ? -50n : 50n;
  return (value + half) / 100n;
}

function applyScenario(input: RegionForecastInput, scenario: ForecastScenario | undefined): RegionForecastInput {
  if (!scenario) return input;
  const exchange = scenario.exchange?.[input.region] ?? null;
  const own = scenario.region === input.region;
  if (!own && exchange === null) return input;
  const months = input.months.map(source => {
    const row = exchange === null ? source : { ...source, exchange: exchange === "0" ? null : (() => {
      const minor = input.region === "RU" ? `-${exchange}` : exchange;
      return { minor, byAverage: false, sources: [{ label: input.region === "RU" ? "Что если: обмен валюты, ушло в месяц" : "Что если: обмен валюты, пришло в месяц", minor }] };
    })() };
    const change = own ? scenario.income : null;
    if (!change || row.month < change.from) return row;
    // No receipts data: only a given positive income replaces it; a percent or a subtraction of nothing stays «нет данных».
    if (!row.income && (change.percent !== null || BigInt(change.minor ?? "0") <= 0n)) return row;
    const base = row.income ? BigInt(row.income.minor) : 0n;
    const delta = change.percent !== null ? percentOf(base, change.percent) : BigInt(change.minor ?? "0");
    if (delta === 0n) return row;
    const label = change.percent !== null ? `Что если: ${change.percent > 0 ? "+" : ""}${change.percent} % поступлений` : "Что если: изменение поступлений";
    const sources = [...row.income?.sources ?? [], { label, minor: delta.toString() }];
    const total = base + delta;
    return { ...row, income: { minor: (total > 0n ? total : 0n).toString(), sources } };
  });
  const goals = own && scenario.goal ? input.goals.map(row => row.id === scenario.goal!.id ? { ...row, minor: scenario.goal!.minor } : row) : input.goals;
  return { ...input, months, goals };
}

export function forecastRegion(base: RegionForecastInput, scenario?: ForecastScenario): RegionForecast {
  const input = applyScenario(base, scenario);
  const left = new Map(input.goals.map(row => [row.id, row.leftMinor === null ? null : BigInt(row.leftMinor)]));
  let saved = input.goals.reduce((sum, row) => sum + BigInt(row.savedMinor ?? "0"), 0n);
  let balance = input.opening.minor === null ? null : BigInt(input.opening.minor);
  let firstDip: RegionForecast["firstDip"] = null;
  let incomeGap: string | null = null;
  const rows = input.months.map((month): ForecastRow => {
    const goals: ForecastSource[] = [];
    for (const plan of input.goals) {
      if (plan.lastMonth !== null && month.month > plan.lastMonth) continue;
      let minor = BigInt(plan.minor);
      const rest = left.get(plan.id) ?? null;
      if (rest !== null && minor > rest) minor = rest;
      if (minor <= 0n) continue;
      if (rest !== null) left.set(plan.id, rest - minor);
      goals.push({ label: plan.title, minor: minor.toString() });
    }
    const oneOff = scenario?.region === input.region && scenario?.oneOff && scenario.oneOff.month === month.month
      ? [{ label: `Что если: ${scenario.oneOff.label}`, minor: scenario.oneOff.minor }] : [];
    const goalsMinor = sumOf(goals);
    const oneOffMinor = sumOf(oneOff);
    const income = month.income ? BigInt(month.income.minor) : 0n;
    const exchange = month.exchange && month.exchange.minor !== "0" ? month.exchange : null;
    const outflow = BigInt(month.mandatory.minor) + BigInt(month.taxes.minor) + BigInt(month.budget.minor) + goalsMinor + oneOffMinor;
    const start = balance;
    // A month with no source of receipts is not a month with none: from it on the balance is unknown.
    if (month.income === null && incomeGap === null) incomeGap = month.month;
    balance = balance === null || incomeGap !== null ? null : balance + income - outflow + BigInt(exchange?.minor ?? "0");
    saved += goalsMinor;
    const negative = balance !== null && balance < 0n;
    if (negative && !firstDip) firstDip = { month: month.month, endMinor: balance!.toString() };
    return {
      month: month.month, startMinor: start === null ? null : start.toString(), incomeMinor: month.income?.minor ?? null, incomeMissing: month.income === null,
      mandatoryMinor: month.mandatory.minor, taxesMinor: month.taxes.minor, budgetMinor: month.budget.minor, budgetByAverage: month.budget.byAverage, budgetMissing: month.budget.missing ?? false,
      goalsMinor: goalsMinor.toString(), oneOffMinor: oneOffMinor.toString(),
      exchangeMinor: exchange?.minor ?? null, exchangeByAverage: exchange?.byAverage ?? false, taxesMissing: month.taxesMissing ?? [], endMinor: balance === null ? null : balance.toString(), negative,
      belowCushion: balance !== null && input.cushionMinor !== null && balance + saved < BigInt(input.cushionMinor),
      sources: { income: month.income?.sources ?? [], mandatory: month.mandatory.sources, taxes: month.taxes.sources, budget: month.budget.sources,
        goals, oneOff, exchange: exchange?.sources ?? [] },
    };
  });
  return { region: input.region, currency: goalCurrency[input.region], opening: input.opening, cushionMinor: input.cushionMinor, rows, firstDip, incomeGap };
}
