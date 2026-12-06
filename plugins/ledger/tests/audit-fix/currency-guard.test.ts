// Guard: no total of the budget, the forecast or «свободно» adds terms of different currencies (audit № 1).
import assert from "node:assert/strict";
import { test } from "node:test";
import { mandatoryMonth, type RecurringPayment } from "../../src/core/budget/mandatory.ts";
import { budgetMonth } from "../../src/core/budget/month.ts";
import { forecastMonths } from "../../src/core/forecast/build.ts";
import { sumInCurrency } from "../../src/core/money.ts";
import { categoryList } from "../../src/core/personal/categories.ts";

test("страж суммы: слагаемое другой валюты — ошибка, а не смешение", () => {
  assert.equal(sumInCurrency([{ minor: "100", currency: "EUR" }, { minor: null, currency: "EUR" }, { minor: "5", currency: "EUR" }], "EUR"), 105n);
  assert.throws(() => sumInCurrency([{ minor: "100", currency: "EUR" }, { minor: "500000", currency: "RUB" }], "EUR"),
    /валюты не складываются/u);
});

// A small deterministic generator: the same sets on every run.
function random(seed: number) {
  let state = seed >>> 0;
  return () => (state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

test("случайные наборы обязательных в EUR, RUB и USD в обоих регионах: итоги — только валюта региона", () => {
  const categories = categoryList([]);
  const own = { ES: "EUR", RU: "RUB" } as const;
  for (let seed = 1; seed <= 200; seed++) {
    const next = random(seed);
    const recurring: RecurringPayment[] = Array.from({ length: 1 + Math.floor(next() * 6) }, (_, index) => {
      const currency = ["EUR", "RUB", "USD"][Math.floor(next() * 3)];
      const region = next() < 0.5 ? "ES" as const : "RU" as const;
      const minor = String(1 + Math.floor(next() * 900000));
      const paid = next() < 0.4;
      return { id: `s${index}`, title: `Платёж ${index}`, region, currency, period: "month" as const, nextDate: "2026-12-10", expectedMinor: minor,
        category: "housing", owner: true, operations: paid ? [{ account: "a", id: `o${index}`, date: "2026-12-10", minor: `-${minor}` }] : [] };
    });
    const mandatory = mandatoryMonth({ month: "2026-12", today: "2026-12-21", categories, recurring, taxes: [], credits: [] });
    const budget = budgetMonth({ month: "2026-12", today: "2026-12-21", categories, operations: [], limits: [], mandatory, mandatoryRefs: new Set() });
    for (const region of ["ES", "RU"] as const) {
      // Expected from the generated payments directly: Σ of this region's payments in its own currency.
      const ownRows = recurring.filter(row => row.region === region && row.currency === own[region]);
      const expected = ownRows.reduce((sum, row) => sum + BigInt(row.expectedMinor), 0n);
      assert.equal(mandatory[region].totalMinor, expected.toString(), `seed ${seed} ${region}`);
      assert.equal(budget[region].freeMinor, (-expected).toString(), `seed ${seed} ${region}`);
      const foreign = recurring.filter(row => row.region === region && row.currency !== own[region]);
      for (const currency of new Set(foreign.map(row => row.currency))) {
        const line = mandatory[region].foreign.find(row => row.currency === currency)!;
        assert.equal(line.totalMinor, foreign.filter(row => row.currency === currency).reduce((sum, row) => sum + BigInt(row.expectedMinor), 0n).toString());
      }
      const months = forecastMonths({ today: "2026-12-01", region, operations: [], categories, mandatoryRefs: new Set(), limits: [],
        mandatory: new Map([["2026-12", mandatory[region]]]), receipts: [], payslips: [] });
      const unpaid = ownRows.filter(row => !row.operations.length).reduce((sum, row) => sum + BigInt(row.expectedMinor), 0n);
      assert.equal(months[0].mandatory.minor, unpaid.toString(), `seed ${seed} ${region} forecast`);
    }
  }
});
