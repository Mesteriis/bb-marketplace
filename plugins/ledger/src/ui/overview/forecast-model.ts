// The forecast of free money on «Обзор»: the points of the line, the figure at the end of the horizon and the grid.
import { monthTitle } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";

export type Horizon = 1 | 3 | 12;
/** What the line reads of a forecast: a region's own (`RegionForecastView` fits) or the combined one of «Все». */
export type ForecastInput = {
  currency: string; incomeGap: string | null; opening: { minor: string | null };
  rows: readonly { month: string; endMinor: string | null }[];
};

export interface ForecastSeries {
  /** Today and the ends of the months; a month the forecast cannot count keeps its place with `null`. */
  points: readonly { label: string; minor: string | null }[];
  figure: string;
  caption: string;
  /** Five grid lines, lowest first. */
  ticks: readonly { minor: string; label: string }[];
}

const noData = "нет данных";
const steps = [1, 2, 2.5, 5, 10];

/** The smallest round step not below `value`: 1, 2, 2.5 or 5 times a power of ten. */
function roundStep(value: number) {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return steps.find(step => step * power >= value)! * power;
}

/** Whole units, thousands as «10 тыс.». */
function tickLabel(units: number) {
  const sign = units < 0 ? "−" : "";
  const size = Math.abs(units);
  if (size < 1000) return `${sign}${size}`;
  return `${sign}${String(size / 1000).replace(".", ",")} тыс.`;
}

function grid(values: readonly number[]): ForecastSeries["ticks"] {
  if (!values.length) return [];
  const low = Math.min(0, ...values) / 100;
  const high = Math.max(0, ...values) / 100;
  let step = roundStep((high - low) / 4);
  let start = Math.floor(low / step) * step;
  // A lowered start may leave the top short: take the next round step.
  while (start + 4 * step < high) {
    step = roundStep(step * 1.01);
    start = Math.floor(low / step) * step;
  }
  return [0, 1, 2, 3, 4].map(index => {
    const units = start + index * step;
    return { minor: String(Math.round(units * 100)), label: tickLabel(units) };
  });
}

/** The base forecast of a region over the horizon: today's opening and the ends of the next months. */
export function forecastSeries(view: ForecastInput, horizon: Horizon): ForecastSeries {
  const rows = view.rows.slice(0, horizon);
  if (view.opening.minor === null && !rows.length) return { points: [], figure: noData, caption: "", ticks: [] };
  const points = [
    { label: "Сегодня", minor: view.opening.minor },
    ...rows.map(row => ({ label: monthTitle(row.month).slice(0, 3), minor: row.endMinor })),
  ];
  const last = rows.at(-1);
  const end = last ? last.endMinor : view.opening.minor;
  return {
    points,
    figure: end === null ? noData : amount(end, view.currency),
    // Without receipts the balance is not counted from the gap on: the caption names the month instead of an end.
    caption: !last ? "Сегодня"
      : view.incomeGap && view.incomeGap <= last.month ? `Нет данных о поступлениях (${monthTitle(view.incomeGap).toLowerCase()} и далее): остаток не считается.`
      : `На конец периода: ${monthTitle(last.month).toLowerCase()}`,
    ticks: grid(points.flatMap(point => point.minor === null ? [] : [Number(point.minor)])),
  };
}

/** What «Cash Flow» reads of a region's forecast: the line's input and what the opening is made of. */
export type PlanInput = ForecastInput & { opening: { minor: string | null; lines?: readonly { label: string; minor: string }[] } };
export interface PlanFigure {
  id: "opening" | "end" | "effect"; label: string; value: string; note: string; tone: "success" | "error" | "neutral";
}

/** A sum with its sign said: a rise reads «+», a fall «−». */
function signed(minor: bigint, currency: string) {
  return `${minor > 0n ? "+" : ""}${amount(minor.toString(), currency)}`;
}

/**
 * «Cash Flow»: the base forecast over the horizon, a scenario beside it and the three figures above them. Both lines
 * share one grid; the effect is the scenario's end less the base's — never a difference with an end that is not counted.
 */
export function forecastPlan(base: PlanInput, scenario: PlanInput | null, horizon: Horizon): {
  series: ForecastSeries; compare: ForecastSeries["points"] | null; figures: PlanFigure[];
} {
  const own = forecastSeries(base, horizon);
  const other = scenario && forecastSeries(scenario, horizon);
  const known = [...own.points, ...other?.points ?? []].flatMap(point => point.minor === null ? [] : [Number(point.minor)]);
  const end = (view: PlanInput) => (view.rows.slice(0, horizon).at(-1) ?? { endMinor: view.opening.minor }).endMinor;
  const last = base.rows.slice(0, horizon).at(-1);
  const baseEnd = end(base);
  const scenarioEnd = scenario ? end(scenario) : null;
  const difference = baseEnd !== null && scenarioEnd !== null ? BigInt(scenarioEnd) - BigInt(baseEnd) : null;
  const lines = base.opening.lines ?? [];
  return {
    series: { ...own, ticks: grid(known) }, compare: other ? other.points : null,
    figures: [
      // The forecast opens from the accounts less the goals' money — a balance, not the free sum of «Обзор».
      { id: "opening", label: "Остаток на начало", tone: "neutral",
        value: base.opening.minor === null ? noData : amount(base.opening.minor, base.currency),
        note: base.opening.minor === null ? "Нет данных об остатках: загрузите выписку"
          : lines.length ? lines.map(line => `${line.label} ${amount(line.minor, base.currency)}`).join(" · ") : "Остатки счетов" },
      { id: "end", label: "Прогноз на конец периода", value: own.figure, note: own.caption, tone: "neutral" },
      !scenario ? { id: "effect", label: "Эффект сценария", value: "—", note: "Сценарий не задан", tone: "neutral" }
        : difference === null ? { id: "effect", label: "Эффект сценария", value: noData, tone: "neutral",
          note: baseEnd === null ? "Базовый прогноз на конец периода не посчитан" : "Сценарий на конец периода не посчитан" }
        : { id: "effect", label: "Эффект сценария", value: signed(difference, base.currency),
          note: `Сценарий на конец периода (${monthTitle(last!.month).toLowerCase()}): ${amount(scenarioEnd!, base.currency)}`, tone: difference > 0n ? "success" : difference < 0n ? "error" : "neutral" },
    ],
  };
}
