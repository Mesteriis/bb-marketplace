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
