// The forecast is counted once per data version and day: «Обзор» reads the card and the forecast page reads the view
// from the same count; a write, another day or a failure counts anew. A scenario is counted beside the kept base.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mandatoryRefs } from "../../src/core/budget/mandatory.ts";
import { categoryList } from "../../src/core/personal/categories.ts";
import { createForecast, type ForecastDeps } from "../../src/adapters/bb/forecast/service.ts";

function stand(options: { taxesReady?: boolean } = {}) {
  const state = { version: "1:1", today: "2026-12-04", plans: 0, balances: 0, fail: false, taxesFail: false, taxesReady: options.taxesReady ?? true };
  const categories = categoryList([]);
  const taxes = Object.assign(async () => {
    if (state.taxesFail) throw new Error("сроки налогов не посчитаны");
    return { rows: [], notes: [], past: undefined };
  }, {
    ready: () => state.taxesReady ? Promise.resolve({ rows: [], notes: [], past: undefined }) : null,
  });
  const deps = {
    today: () => state.today,
    version: () => state.version,
    budget: {
      async plan() {
        state.plans++;
        if (state.fail) throw new Error("план не прочитан");
        return { today: state.today, categories, payments: [], refs: mandatoryRefs([], categories), operations: [], waitingRefs: new Set<string>(),
          limits: [], credits: [] };
      },
    },
    goals: { active: async () => [] },
    accounts: {
      views: () => [{ id: "es", bank: "BBVA", holder: "Synthetic Holder", country: "ES", kind: "current", purpose: "personal", currencies: ["EUR"],
        closedOn: null, archived: false }],
      currentBalances() {
        state.balances++;
        return [{ account: "es", currency: "EUR", minor: "250000", date: "2026-12-03" }];
      },
    },
    taxes,
    invoices: () => [],
    payslips: async () => [],
  } as unknown as ForecastDeps;
  return { state, forecast: createForecast(deps) };
}

test("two reads of one data version and day count the forecast once and answer the same", async () => {
  const { state, forecast } = stand();
  const first = await forecast.view();
  const second = await forecast.view();
  assert.equal(state.plans, 1);
  assert.equal(state.balances, 1);
  assert.equal(JSON.stringify(second), JSON.stringify(first));
  assert.equal(first.ES.base.rows.length, 12);
  assert.equal(first.ES.base.rows[0].month, "2026-12");
});

test("the card of «Обзор» reads from the count the forecast page made, and says its taxes are counted", async () => {
  const { state, forecast } = stand({ taxesReady: false });
  await forecast.view();
  const card = await forecast.card();
  assert.equal(state.plans, 1);
  assert.deepEqual(card, { taxes: true, ES: { currency: "EUR", firstDip: null, goal: null }, RU: { currency: "RUB", firstDip: null, goal: null } });
});

test("the card alone does not wait for the tax deadlines and keeps nothing while they are not counted", async () => {
  const { state, forecast } = stand({ taxesReady: false });
  assert.equal((await forecast.card()).taxes, false);
  assert.equal((await forecast.card()).taxes, false);
  assert.equal(state.plans, 2);
  // Counted since: the card says so at once, and keeps its count from then on.
  state.taxesReady = true;
  assert.equal((await forecast.card()).taxes, true);
  assert.equal((await forecast.card()).taxes, true);
  assert.equal(state.plans, 3);
});

test("a write counts the forecast anew; so does another day", async () => {
  const { state, forecast } = stand();
  await forecast.view();
  state.version = "2:1";
  await forecast.view();
  assert.equal(state.plans, 2);
  state.today = "2026-12-05";
  const next = await forecast.view();
  assert.equal(state.plans, 3);
  assert.equal(next.today, "2026-12-05");
});

test("reads that come while the forecast is being counted wait for the same count", async () => {
  const { state, forecast } = stand();
  const [first, second, card] = await Promise.all([forecast.view(), forecast.view(), forecast.card()]);
  assert.equal(state.plans, 1);
  assert.equal(JSON.stringify(second), JSON.stringify(first));
  assert.equal(card.taxes, true);
});

test("a failed count is not kept: the next read counts again", async () => {
  const { state, forecast } = stand();
  state.fail = true;
  await assert.rejects(forecast.view(), /план не прочитан/u);
  state.fail = false;
  assert.equal((await forecast.view()).ES.base.rows.length, 12);
  assert.equal(state.plans, 2);
});

test("a scenario is counted beside the kept base and leaves the base as it was", async () => {
  const { state, forecast } = stand();
  const base = await forecast.view();
  const withScenario = await forecast.view({ region: "ES", income: null, oneOff: { month: "2027-02", minor: "-50000", label: "Ремонт" }, goal: null });
  assert.equal(state.plans, 1);
  assert.equal(base.ES.scenario, null);
  assert.notEqual(withScenario.ES.scenario, null);
  assert.equal(withScenario.RU.scenario, null);
  assert.equal(JSON.stringify(withScenario.ES.base), JSON.stringify(base.ES.base));
  assert.equal(JSON.stringify(await forecast.view()), JSON.stringify(base));
});

test("the card does not fail with the forecast page's count: when the tax deadlines cannot be counted it answers without them, as before", async () => {
  const { state, forecast } = stand({ taxesReady: false });
  state.taxesFail = true;
  const [view, card] = await Promise.allSettled([forecast.view(), forecast.card()]);
  assert.equal(view.status, "rejected");
  assert.deepEqual(card, { status: "fulfilled", value: { taxes: false, ES: { currency: "EUR", firstDip: null, goal: null },
    RU: { currency: "RUB", firstDip: null, goal: null } } });
});
