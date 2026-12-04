import assert from "node:assert/strict";
import { test } from "node:test";
import { proposeLimits } from "../../src/core/budget/limits.ts";
import { mandatoryMonth, mandatoryRefs, type RecurringPayment } from "../../src/core/budget/mandatory.ts";
import { budgetMonth, type BudgetOperation } from "../../src/core/budget/month.ts";
import { categoryList } from "../../src/core/personal/categories.ts";

test("скорость: месяц бюджета на 20 000 операций ≤ 150 мс (лучший из пяти тёплых прогонов)", () => {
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
  const limits = ["groceries", "cafe", "transport"].flatMap(category => [
    { region: "ES" as const, currency: "EUR", category, from: "2026-01", minor: "60000" },
    { region: "RU" as const, currency: "RUB", category, from: "2026-06", minor: "6000000" },
  ]);
  const run = () => {
    const refs = mandatoryRefs(recurring, categories);
    const mandatory = mandatoryMonth({ month: "2026-11", today: "2026-11-20", categories, recurring, taxes: [], credits: [] });
    proposeLimits({ month: "2026-11", operations, categories, mandatoryRefs: refs });
    return budgetMonth({ month: "2026-11", today: "2026-11-20", categories, operations, limits, mandatory, mandatoryRefs: refs });
  };
  run();
  let best = Infinity;
  for (let round = 0; round < 5; round++) {
    const started = performance.now();
    run();
    best = Math.min(best, performance.now() - started);
  }
  assert.ok(best <= 150, `месяц бюджета: ${best.toFixed(1)} мс`);
});
