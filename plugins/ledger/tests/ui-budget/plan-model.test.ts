import assert from "node:assert/strict";
import { test } from "node:test";
import { dipText, emptyScenario, goalPercent, monthShort, scenarioOf } from "../../src/ui/budget/plan-model.ts";
import { differenceText } from "../../src/ui/irpf/model.ts";

const nb = "\u00a0";

test("цели и прогноз: процент накопленного, месяц, первый провал", () => {
  assert.equal(goalPercent({ savedMinor: "150000", targetMinor: "600000" }), 25);
  assert.equal(goalPercent({ savedMinor: "700000", targetMinor: "600000" }), 100);
  assert.equal(goalPercent({ savedMinor: null, targetMinor: "600000" }), null);
  assert.equal(monthShort("2027-04"), "апр 2027");
  assert.equal(dipText({ firstDip: { month: "2027-04", endMinor: "-85640" }, currency: "EUR" }), `Провал с апр 2027: −856,40${nb}€`);
  assert.equal(dipText({ firstDip: null, currency: "EUR" }), null);
});

test("«что если»: процент, сумма со знаком, разовая трата, взнос 0; ошибки словами; пустая форма — без сценария", () => {
  const base = emptyScenario("2026-12");
  assert.deepEqual(scenarioOf("ES", base), { scenario: null, error: null });
  assert.deepEqual(scenarioOf("ES", { ...base, incomeMode: "percent", incomeValue: "−20", incomeFrom: "2027-02" }).scenario,
    { region: "ES", income: { from: "2027-02", percent: -20, minor: null }, oneOff: null, goal: null, exchange: null });
  assert.deepEqual(scenarioOf("RU", { ...base, incomeMode: "sum", incomeValue: "-5 000" }).scenario?.income,
    { from: "2026-12", percent: null, minor: "-500000" });
  assert.deepEqual(scenarioOf("ES", { ...base, oneOffSum: "1000", oneOffMonth: "2027-03", oneOffLabel: "Ремонт", goal: "car", goalSum: "0" }).scenario,
    { region: "ES", income: null, oneOff: { month: "2027-03", minor: "100000", label: "Ремонт" }, goal: { id: "car", minor: "0" }, exchange: null });
  assert.deepEqual(scenarioOf("RU", { ...base, exchangeRub: "120 000", exchangeEur: "1300" }).scenario?.exchange, { RU: "12000000", ES: "130000" });
  assert.equal(scenarioOf("RU", { ...base, exchangeEur: "abc" }).error, "Обмен в месяц — сумма или 0, например 120000 ₽ и 1300 €.");
  assert.equal(scenarioOf("ES", { ...base, incomeMode: "percent", incomeValue: "abc" }).error, "Процент — целое число от −100 до 500, например −20.");
  assert.equal(scenarioOf("ES", { ...base, oneOffSum: "-3" }).error, "Разовая трата — сумма больше нуля.");
});

test("общая декларация: разница словами", () => {
  assert.equal(differenceText("-105400"), `Общая подача выгоднее на 1${nb}054,00${nb}€.`);
  assert.equal(differenceText("0"), "Итог одинаковый.");
  assert.equal(differenceText(null), null);
});
