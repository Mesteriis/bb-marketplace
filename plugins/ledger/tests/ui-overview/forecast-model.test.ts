import assert from "node:assert/strict";
import { test } from "node:test";
import type { RegionForecastView } from "../../src/core/forecast/contract.ts";
import { forecastSeries } from "../../src/ui/overview/forecast-model.ts";

const nb = " ";
// Only what the series reads: the month and its end.
const row = (month: string, endMinor: string | null) => ({ month, endMinor }) as unknown as RegionForecastView["rows"][number];
const view = (opening: string | null, rows: RegionForecastView["rows"]): RegionForecastView =>
  ({ region: "ES", currency: "EUR", opening: { minor: opening, lines: [] }, cushionMinor: null, rows, firstDip: null }) as unknown as RegionForecastView;
const quarter = view("1078000", [row("2026-12", "2064400"), row("2027-01", "2424400"), row("2027-02", "2784400"), row("2027-03", "3000000")]);

test("a quarter ahead: today and three month ends, the figure is the last end", () => {
  const series = forecastSeries(quarter, 3);
  assert.deepEqual(series.points, [
    { label: "Сегодня", minor: "1078000" }, { label: "Дек", minor: "2064400" }, { label: "Янв", minor: "2424400" }, { label: "Фев", minor: "2784400" },
  ]);
  assert.equal(series.figure, `27${nb}844,00${nb}€`);
  assert.equal(series.caption, "На конец периода: февраль 2027");
});

test("five grid lines from zero to a round top not below the largest value", () => {
  assert.deepEqual(forecastSeries(quarter, 3).ticks, [
    { minor: "0", label: "0" }, { minor: "1000000", label: `10${nb}тыс.` }, { minor: "2000000", label: `20${nb}тыс.` },
    { minor: "3000000", label: `30${nb}тыс.` }, { minor: "4000000", label: `40${nb}тыс.` },
  ]);
  // Small sums keep whole units; a fall below zero opens the scale downwards.
  assert.deepEqual(forecastSeries(view("30000", [row("2026-12", "75000")]), 1).ticks.map(tick => tick.label), ["0", "200", "400", "600", "800"]);
  assert.deepEqual(forecastSeries(view("100000", [row("2026-12", "-150000")]), 1).ticks.map(tick => tick.minor),
    ["-200000", "-100000", "0", "100000", "200000"]);
});

test("the horizon cuts the months: one, three or twelve", () => {
  assert.deepEqual(forecastSeries(quarter, 1).points.map(point => point.label), ["Сегодня", "Дек"]);
  assert.equal(forecastSeries(quarter, 1).caption, "На конец периода: декабрь 2026");
  assert.deepEqual(forecastSeries(quarter, 12).points.map(point => point.label), ["Сегодня", "Дек", "Янв", "Фев", "Мар"]);
});

test("a month the forecast cannot count keeps its place without a value; the figure says so", () => {
  const series = forecastSeries(view("1078000", [row("2026-12", null), row("2027-01", "2424400"), row("2027-02", null)]), 3);
  assert.deepEqual(series.points.map(point => point.minor), ["1078000", null, "2424400", null]);
  assert.equal(series.figure, "нет данных");
});

test("nothing to draw: no opening and no months", () => {
  assert.deepEqual(forecastSeries(view(null, []), 3), { points: [], figure: "нет данных", caption: "", ticks: [] });
});

// Without receipts the forecast stops counting: the caption says from which month instead of naming an end.
test("no receipts data inside the horizon: the caption says where the count stops", () => {
  const gap = { ...view("850000", [row("2026-12", "900000"), row("2027-01", null), row("2027-02", null)]), incomeGap: "2027-01" } as RegionForecastView;
  const series = forecastSeries(gap, 3);
  assert.deepEqual([series.figure, series.caption], ["нет данных", "Нет данных о поступлениях (январь 2027 и далее): остаток не считается."]);
  // The gap lies beyond the chosen horizon: the month is counted as usual.
  assert.deepEqual([forecastSeries(gap, 1).figure, forecastSeries(gap, 1).caption], [`9${nb}000,00${nb}€`, "На конец периода: декабрь 2026"]);
});
