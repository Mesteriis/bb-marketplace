import assert from "node:assert/strict";
import { test } from "node:test";
import { exchangeMonth, exchangeRate } from "../../src/core/personal/exchange.ts";
import { monthSummary } from "../../src/core/personal/summary.ts";
import { categoryList } from "../../src/core/personal/categories.ts";

test("обмен: 100 000 ₽ знакомому и 1 050 € на Revolut — курс 95,24 ₽ за €, справочно", () => {
  assert.equal(exchangeRate("10000000", "105000"), "95,24");
  assert.equal(exchangeRate("1000000", "0"), null);
});

test("обмен: ни доход, ни трата в итогах; строка «ушло ₽ / пришло €» по регионам месяца", () => {
  const rows = [
    { date: "2026-11-10", minor: "-10000000", currency: "RUB", country: "RU", sphere: "exchange", category: null },
    { date: "2026-11-11", minor: "105000", currency: "EUR", country: "LT", sphere: "exchange", category: null },
    { date: "2026-11-12", minor: "-5000", currency: "EUR", country: "ES", sphere: "personal", category: "groceries" },
    { date: "2026-10-12", minor: "40000", currency: "EUR", country: "ES", sphere: "exchange", category: null },
  ];
  const summary = monthSummary("2026-11", categoryList([]), rows);
  assert.deepEqual(summary.regions.map(region => [region.region, region.currencies.map(row => [row.currency, row.incomeMinor, row.expensesMinor])]),
    [["ES", [["EUR", "0", "5000"]]], ["RU", []]]);
  assert.deepEqual(exchangeMonth("2026-11", rows.map(row => ({ ...row, region: row.country === "RU" ? "RU" as const : "ES" as const }))), {
    ES: { currency: "EUR", outMinor: "0", inMinor: "105000", count: 1 },
    RU: { currency: "RUB", outMinor: "10000000", inMinor: "0", count: 1 },
  });
});
