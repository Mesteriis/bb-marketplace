// Audit (installed version) № 1: the budget, the forecast and «свободно» never add EUR and RUB together.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import type { ForecastView } from "../../src/core/forecast/contract.ts";
import { setup } from "../server/fixture.ts";

type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
async function stand(t: TestContext, now = "2026-12-21T10:00:00Z") {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  return { call };
}

test("обязательные 100 EUR и 5 000 RUB в регионе ES: итог ES 100 EUR, рубли отдельной строкой вне итога", async t => {
  const { call } = await stand(t);
  const ids = ["0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01", "0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a02"];
  for (const [index, [currency, minor]] of [["EUR", "10000"], ["RUB", "500000"]].entries()) {
    await call("subscriptions.create", { id: ids[index], title: `Тест ${currency}`, minor, currency, region: "ES", period: "month",
      nextDate: "2026-12-27", sphere: "personal", category: "subscriptions" });
    await call("budget.setMandatory", { subscriptionId: ids[index], mandatory: true });
  }
  const { ES, RU } = await call<BudgetMonthView>("budget.month", { month: "2026-12" });
  assert.equal(ES.currency, "EUR");
  assert.deepEqual(ES.mandatory.rows.map(row => [row.currency, row.minor]), [["EUR", "10000"], ["RUB", "500000"]]);
  assert.equal(ES.mandatory.totalMinor, "10000");
  assert.equal(ES.mandatory.leftMinor, "10000");
  assert.deepEqual(ES.mandatory.foreign, [{ currency: "RUB", totalMinor: "500000", paidMinor: "0", leftMinor: "500000" }]);
  assert.equal(ES.freeLines.find(line => line.key === "mandatory")!.minor, "-10000");
  assert.equal(ES.freeMinor, "-10000");
  assert.equal(RU.mandatory.totalMinor, "0");
  assert.equal(RU.freeMinor, "0");

  const forecast = await call<ForecastView>("forecast.view", {});
  assert.equal(forecast.ES.base.rows[0].mandatoryMinor, "10000");
  assert.equal(forecast.RU.base.rows[0].mandatoryMinor, "0");
});
