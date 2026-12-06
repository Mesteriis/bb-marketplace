import assert from "node:assert/strict";
import { test } from "node:test";
import { mandatoryMonth, mandatoryRefs, type RecurringPayment } from "../../src/core/budget/mandatory.ts";
import type { BudgetOperation } from "../../src/core/budget/month.ts";
import { forecastMonthList, forecastMonths } from "../../src/core/forecast/build.ts";
import { forecastRegion } from "../../src/core/forecast/forecast.ts";
import { bestCpu } from "../speed-measure.ts";
import { categoryList } from "../../src/core/personal/categories.ts";

test("скорость: прогноз 12 месяцев обоих регионов на 20 000 операций ≤ 200 мс (процессорное время, лучший из семи тёплых прогонов)", () => {
  const categories = categoryList([]);
  const spend = ["groceries", "cafe", "transport", "health", "home", null];
  const operations: BudgetOperation[] = Array.from({ length: 20_000 }, (_, index) => {
    const day = 1 + (index % 28);
    const month = 1 + (index % 12);
    return { account: index % 3 ? "bbva" : "tb", id: `op${index}`, date: `2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
      minor: index % 17 ? `-${1000 + index % 5000}` : `${20000 + index}`, currency: index % 3 ? "EUR" : "RUB", region: index % 3 ? "ES" : "RU",
      sphere: index % 11 ? "personal" : "business", category: spend[index % spend.length] };
  });
  const recurring: RecurringPayment[] = Array.from({ length: 40 }, (_, index) => ({
    id: `s${index}`, title: `Платёж ${index}`, region: index % 2 ? "ES" : "RU", currency: index % 2 ? "EUR" : "RUB", period: "month",
    nextDate: "2026-12-05", expectedMinor: "5000", category: index % 4 ? "housing" : "subscriptions", owner: null,
    operations: operations.slice(index * 10, index * 10 + 10).map(row => ({ account: row.account, id: row.id, date: row.date, minor: row.minor })),
  }));
  const limits = ["groceries", "cafe", "transport"].map(category => ({ region: "ES" as const, currency: "EUR", category, from: "2027-03", minor: "60000" }));
  const today = "2026-12-04";
  const run = () => {
    const refs = mandatoryRefs(recurring, categories);
    const months = forecastMonthList(today);
    const mandatory = months.map(month => mandatoryMonth({ month, today, categories, recurring, taxes: [], credits: [] }));
    return (["ES", "RU"] as const).map(region => forecastRegion({ region, opening: { minor: "100000", lines: [] }, cushionMinor: null,
      goals: [{ id: "g", title: "Цель", minor: "30000", lastMonth: null, leftMinor: null, savedMinor: "0" }],
      months: forecastMonths({ today, region, operations, categories, mandatoryRefs: refs, limits,
        mandatory: new Map(months.map((month, index) => [month, mandatory[index][region]])), receipts: [], payslips: [] }) }));
  };
  run();
  // The CPU time of the forecast, the best of seven runs: the bound holds under the machine's load (tests/speed-measure.ts).
  const best = bestCpu(run).elapsed;
  assert.ok(best <= 200, `прогноз: ${best.toFixed(1)} мс процессорного времени`);
});
