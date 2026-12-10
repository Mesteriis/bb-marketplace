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

// «Cash Flow»: the forecast's three figures and the two lines over one grid.
const plan = (opening: string | null, ends: (string | null)[], lines: { label: string; minor: string }[] = []) => ({ currency: "EUR", incomeGap: null as string | null,
  opening: { minor: opening, lines }, rows: ends.map((endMinor, index) => ({ month: ["2026-12", "2027-01", "2027-02"][index], endMinor })) });
const baseline = plan("1078000", ["2064400", "2424400", "2784400"], [{ label: "Счета", minor: "1100000" }, { label: "Цели", minor: "-22000" }]);

test("the plan without a scenario: the opening with what it is made of, the end of the period, no effect", async () => {
  const { forecastPlan } = await import("../../src/ui/overview/forecast-model.ts");
  const { figures, compare, series } = forecastPlan(baseline, null, 3);
  assert.deepEqual(figures, [
    { id: "opening", label: "Остаток на начало", value: `10${nb}780,00${nb}€`, note: `Счета 11${nb}000,00${nb}€ · Цели −220,00${nb}€`, tone: "neutral" },
    { id: "end", label: "Прогноз на конец периода", value: `27${nb}844,00${nb}€`, note: "На конец периода: февраль 2027", tone: "neutral" },
    { id: "effect", label: "Эффект сценария", value: "—", note: "Сценарий не задан", tone: "neutral" },
  ]);
  assert.equal(compare, null);
  assert.deepEqual(series.points.map(point => point.minor), ["1078000", "2064400", "2424400", "2784400"]);
});

test("a scenario below the base: the effect keeps its minus and the error ink; above — a plus and success", async () => {
  const { forecastPlan } = await import("../../src/ui/overview/forecast-model.ts");
  const lower = forecastPlan(baseline, plan("1078000", ["2064400", "2221400", "2678400"]), 3);
  assert.deepEqual(lower.figures[2], { id: "effect", label: "Эффект сценария", value: `−1${nb}060,00${nb}€`, note: `Сценарий на конец периода (февраль 2027): 26${nb}784,00${nb}€`, tone: "error" });
  assert.deepEqual(lower.compare?.map(point => [point.label, point.minor]), [["Сегодня", "1078000"], ["Дек", "2064400"], ["Янв", "2221400"], ["Фев", "2678400"]]);
  const higher = forecastPlan(baseline, plan("1078000", ["2064400", "2424400", "2834400"]), 3);
  assert.deepEqual([higher.figures[2].value, higher.figures[2].tone], [`+500,00${nb}€`, "success"]);
  const same = forecastPlan(baseline, plan("1078000", ["2064400", "2424400", "2784400"]), 3);
  assert.deepEqual([same.figures[2].value, same.figures[2].tone], [`0,00${nb}€`, "neutral"]);
  // The horizon cuts both lines: a month ahead the scenario has not parted from the base yet.
  assert.deepEqual([forecastPlan(baseline, plan("1078000", ["2064400", "2221400", "2678400"]), 1).figures[2].value, lower.figures[1].value], [`0,00${nb}€`, `27${nb}844,00${nb}€`]);
});

test("one grid holds both lines: a scenario above the base lifts the top", async () => {
  const { forecastPlan } = await import("../../src/ui/overview/forecast-model.ts");
  assert.deepEqual(forecastPlan(baseline, null, 3).series.ticks.map(tick => tick.minor), ["0", "1000000", "2000000", "3000000", "4000000"]);
  assert.deepEqual(forecastPlan(baseline, plan("1078000", ["2064400", "2424400", "7000000"]), 3).series.ticks.map(tick => tick.minor),
    ["0", "2000000", "4000000", "6000000", "8000000"]);
});

test("an end the forecast cannot count: «нет данных» for the end and the effect, never a difference with nothing", async () => {
  const { forecastPlan } = await import("../../src/ui/overview/forecast-model.ts");
  const gap = { ...plan("1078000", ["2064400", null, null]), incomeGap: "2027-01" };
  const { figures } = forecastPlan(gap, plan("1078000", ["2064400", "2221400", "2678400"]), 3);
  assert.deepEqual(figures.slice(1).map(row => [row.value, row.note]), [
    ["нет данных", "Нет данных о поступлениях (январь 2027 и далее): остаток не считается."], ["нет данных", "Базовый прогноз на конец периода не посчитан"]]);
  assert.deepEqual(forecastPlan(plan(null, [null, null, null]), null, 3).figures[0], { id: "opening", label: "Остаток на начало", value: "нет данных",
    note: "Нет данных об остатках: загрузите выписку", tone: "neutral" });
});

// Review of «Cash Flow»: the effect belongs to the chosen period — its note names the period's last month, so a change
// beyond it (a one-off cost in a later month) is not read as «no effect at all».
test("the effect names the period it is counted for", async () => {
  const { forecastPlan } = await import("../../src/ui/overview/forecast-model.ts");
  const later = plan("1078000", ["2064400", "2424400", "2484400"]);
  assert.deepEqual(forecastPlan(baseline, later, 1).figures[2], { id: "effect", label: "Эффект сценария", value: `0,00${nb}€`,
    note: `Сценарий на конец периода (декабрь 2026): 20${nb}644,00${nb}€`, tone: "neutral" });
  assert.equal(forecastPlan(baseline, later, 3).figures[2].value, `−3${nb}000,00${nb}€`);
});
