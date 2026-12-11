// The neighbours of the «Финансы» and «Налоги» tabs in the wide dashboard's right column
// (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W8): «Личные финансы», «Подписки» and «Налоги Испании» in a short
// form. Every sum is the neighbour's own read; sums in different currencies and of different countries are never added.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MonthSummary } from "../../src/core/personal/summary.ts";
import type { Forecast } from "../../src/core/subscriptions/forecast.ts";
import type { VatQuarterView } from "../../src/core/spain-tax/contract.ts";
import { nearPersonal } from "../../src/ui/personal/near-model.ts";
import { nearSubscriptions } from "../../src/ui/subscriptions/near-model.ts";
import { nearSpainTax } from "../../src/ui/spain-tax/near-model.ts";

const nb = " ";
const totals = (currency: string, incomeMinor: string, expensesMinor: string, netMinor: string) =>
  ({ currency, incomeMinor, expensesMinor, netMinor, expenses: [], income: [], spheres: [], previous: {}, average: {} });
const month = (regions: unknown[]): MonthSummary => ({ month: "2026-11", regions } as unknown as MonthSummary);

test("«Личные финансы» beside: Spain's difference of the month with its income and expenses; Russia's difference apart, in roubles", () => {
  assert.deepEqual(nearPersonal(month([
    { region: "ES", currencies: [totals("EUR", "251250", "14620", "236630")] },
    { region: "RU", currencies: [totals("RUB", "0", "249000", "-249000")] },
  ])), { value: `2${nb}366,30${nb}€`, tone: "success", note: "Разница · ноябрь 2026 · Испания",
    rows: [{ label: "Доходы", value: `2${nb}512,50${nb}€` }, { label: "Расходы", value: `146,20${nb}€` }],
    also: { note: "Разница · Россия", value: `−2${nb}490,00${nb}₽`, tone: "error" } });
});

test("«Личные финансы» beside: a second currency of the country is a line of its own; a month without operations says so, never a zero", () => {
  assert.deepEqual(nearPersonal(month([{ region: "ES", currencies: [totals("EUR", "100000", "30000", "70000"), totals("USD", "0", "5000", "-5000")] }])).rows,
    [{ label: "Доходы", value: `1${nb}000,00${nb}€` }, { label: "Расходы", value: `300,00${nb}€` }, { label: "Разница, USD", value: `−50,00${nb}$` }]);
  assert.deepEqual(nearPersonal(month([])), { value: "—", tone: "neutral", note: "За ноябрь 2026 операций нет.", rows: [] });
});

test("«Личные финансы» beside: a further currency of the second country is not dropped — a line named by its country and currency", () => {
  assert.deepEqual(nearPersonal(month([{ region: "ES", currencies: [totals("EUR", "100000", "30000", "70000")] },
    { region: "RU", currencies: [totals("RUB", "0", "29900", "-29900"), totals("USD", "5000", "0", "5000")] }])), {
    value: `700,00${nb}€`, tone: "success", note: "Разница · ноябрь 2026 · Испания",
    rows: [{ label: "Доходы", value: `1${nb}000,00${nb}€` }, { label: "Расходы", value: `300,00${nb}€` }, { label: "Разница · Россия, USD", value: `50,00${nb}$` }],
    also: { note: "Разница · Россия", value: `−299,00${nb}₽`, tone: "error" } });
});

const total = (region: "ES" | "RU", sphere: "personal" | "business", currency: string, minor: string, count: number, reimbursableMinor = "0") =>
  ({ region, sphere, currency, minor, count, reimbursableMinor });
const forecast = (rows: unknown[], doubtful: unknown[] = []): Forecast =>
  ({ from: "2026-12-03", to: "2027-01-02", payments: [], totals: rows, doubtful } as unknown as Forecast);

test("«Подписки» beside: the next thirty days by country and sphere, each sum in its currency; what is in doubt apart", () => {
  assert.deepEqual(nearSubscriptions(forecast([total("ES", "personal", "EUR", "21498", 3), total("ES", "business", "EUR", "12800", 3, "700"), total("RU", "personal", "RUB", "29900", 1)],
    [total("ES", "personal", "EUR", "950", 1)])), {
    value: `214,98${nb}€`, tone: "neutral", note: "До 02.01.2027 · Испания · Личное · списаний: 3",
    rows: [{ label: "Испания · Autónomo · списаний: 3", value: `128,00${nb}€` }, { label: "Россия · Личное · списаний: 1", value: `299,00${nb}₽` },
      { label: "Под вопросом · Испания · Личное", value: `9,50${nb}€` }] });
});

test("«Подписки» beside: nothing expected is said in words", () => {
  assert.deepEqual(nearSubscriptions(forecast([])), { value: "—", tone: "neutral", note: "Списаний по подпискам до 02.01.2027 не ожидается.", rows: [] });
});

const quarter = (over: Partial<VatQuarterView>): VatQuarterView => ({ year: 2026, quarter: 4, resultMinor: "-2100", complete: false, dueOn: "2027-02-01",
  boxes: [{ box: "27", minor: "0", text: null }, { box: "45", minor: "2100", text: null }], ...over } as unknown as VatQuarterView);

test("«Налоги Испании» beside: the quarter's result of the 303 as the screen says it, the two sums behind it, the state and the deadline", () => {
  assert.deepEqual(nearSpainTax(quarter({})), { value: `−21,00${nb}€`, tone: "success", note: "Результат 303 · 4 квартал 2026 · a compensar",
    rows: [{ label: "Начислено (27)", value: `0,00${nb}€` }, { label: "К вычету (45)", value: `21,00${nb}€` },
      { label: "Данные квартала", value: "неполные" }, { label: "Срок", value: "01.02.2027" }] });
  assert.deepEqual(nearSpainTax(quarter({ resultMinor: "30000", complete: true, dueOn: null })), { value: `300,00${nb}€`, tone: "neutral", note: "Результат 303 · 4 квартал 2026 · к уплате",
    rows: [{ label: "Начислено (27)", value: `0,00${nb}€` }, { label: "К вычету (45)", value: `21,00${nb}€` }, { label: "Данные квартала", value: "полные" }] });
  assert.deepEqual(nearSpainTax(quarter({ resultMinor: null })).value, "не считается");
  // A casilla the quarter does not hold is not written as a zero.
  assert.deepEqual(nearSpainTax(quarter({ boxes: [{ box: "45", minor: "2100", text: null }] } as never)).rows.map(row => row.label), ["К вычету (45)", "Данные квартала", "Срок"]);
});
