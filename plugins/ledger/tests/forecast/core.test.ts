import assert from "node:assert/strict";
import { test } from "node:test";
import { forecastRegion, type ForecastMonthInput, type GoalPlan } from "../../src/core/forecast/forecast.ts";
import { forecastMonths, forecastMonthList } from "../../src/core/forecast/build.ts";
import { categoryList } from "../../src/core/personal/categories.ts";
import type { MandatoryRegion } from "../../src/core/budget/mandatory.ts";

const months = forecastMonthList("2026-12-04");
const term = (minor: string, label = "x") => ({ minor, sources: minor === "0" ? [] : [{ label, minor }] });
const flat = (income: string | null): ForecastMonthInput[] => months.map(month => ({
  month, income: income === null ? null : term(income, "Поступления"), mandatory: term("150000"), taxes: term(month === "2027-01" ? "185640" : "0"),
  budget: { ...term("120000"), byAverage: false },
}));
const saving: GoalPlan[] = [{ id: "car", title: "Машина", minor: "30000", lastMonth: null, leftMinor: null, savedMinor: "0" }];

test("12 месяцев: декабрь 2026 — ноябрь 2027", () => {
  assert.deepEqual([months.length, months[0], months[11]], [12, "2026-12", "2027-11"]);
});

test("прогноз: остаток 4 000, поступления 3 000, обязательные 1 500, бюджет 1 200, взнос 300, налог 1 856,40 в январе → 4 000; 2 143,60; 2 143,60", () => {
  const view = forecastRegion({ region: "ES", opening: { minor: "400000", lines: [] }, months: flat("300000"), goals: saving, cushionMinor: null });
  assert.equal(view.currency, "EUR");
  assert.deepEqual(view.rows.slice(0, 3).map(row => [row.month, row.startMinor, row.endMinor, row.goalsMinor]), [
    ["2026-12", "400000", "400000", "30000"], ["2027-01", "400000", "214360", "30000"], ["2027-02", "214360", "214360", "30000"],
  ]);
  assert.equal(view.firstDip, null);
});

test("поступления 2 000 € с февраля — провал ниже нуля в апреле 2027 (−856,40)", () => {
  // Feb 2 143,60 + 2 000 − 3 000 = 1 143,60; Mar 143,60; Apr −856,40.
  const input = flat("300000").map(row => row.month >= "2027-02" ? { ...row, income: term("200000") } : row);
  const view = forecastRegion({ region: "ES", opening: { minor: "400000", lines: [] }, months: input, goals: saving, cushionMinor: null });
  assert.deepEqual(view.rows.slice(2, 5).map(row => [row.month, row.endMinor, row.negative]),
    [["2027-02", "114360", false], ["2027-03", "14360", false], ["2027-04", "-85640", true]]);
  assert.deepEqual(view.firstDip, { month: "2027-04", endMinor: "-85640" });
});

test("«что если»: −50 % поступлений с февраля и разовая трата 1 000 € в марте — рядом с базовым, база не меняется", () => {
  const base = { region: "ES" as const, opening: { minor: "400000", lines: [] }, months: flat("300000"), goals: saving, cushionMinor: null };
  const scenario = forecastRegion(base, { region: "ES", income: { from: "2027-02", percent: -50, minor: null },
    oneOff: { month: "2027-03", minor: "100000", label: "Ремонт" }, goal: null });
  // Feb: 2 143,60 + 1 500 − 3 000 = 643,60; Mar: 643,60 + 1 500 − 3 000 − 1 000 = −1 856,40.
  assert.deepEqual(scenario.rows.slice(1, 4).map(row => row.endMinor), ["214360", "64360", "-185640"]);
  assert.deepEqual(scenario.firstDip, { month: "2027-03", endMinor: "-185640" });
  assert.equal(base.months[3].income!.minor, "300000");
  const plus = forecastRegion(base, { region: "ES", income: { from: "2027-02", percent: null, minor: "50000" }, oneOff: null,
    goal: { id: "car", minor: "0" } });
  // No contribution: Dec 4 300; Jan 4 300 + 3 000 − 2 700 − 1 856,40 = 2 743,60; Feb 2 743,60 + 3 500 − 2 700 = 3 543,60.
  assert.deepEqual([plus.rows[2].endMinor, plus.rows[2].goalsMinor, plus.rows[0].goalsMinor], ["354360", "0", "0"]);
});

test("взносы: до месяца срока включительно и не больше остатка до цели; ниже подушки — все деньги меньше её суммы", () => {
  const goals: GoalPlan[] = [{ id: "trip", title: "Отпуск", minor: "30000", lastMonth: "2027-02", leftMinor: "70000", savedMinor: "10000" }];
  const view = forecastRegion({ region: "ES", opening: { minor: "100000", lines: [] }, months: flat("270000"), goals, cushionMinor: "100000" });
  assert.deepEqual(view.rows.slice(0, 4).map(row => [row.goalsMinor, row.endMinor, row.belowCushion]), [
    // Dec: 70 000 free + 40 000 saved = 110 000 ≥ 100 000.
    ["30000", "70000", false],
    // Jan: 70 000 + 270 000 − 270 000 − 185 640 − 30 000 = −145 640; all money −145 640 + 70 000 saved < 100 000.
    ["30000", "-145640", true],
    ["10000", "-155640", true],
    ["0", "-155640", true],
  ]);
});

test("нет данных о поступлениях — «нет данных», а не ноль; нет остатка — остатки не считаются", () => {
  const view = forecastRegion({ region: "RU", opening: { minor: null, lines: [] }, months: flat(null), goals: [], cushionMinor: null });
  assert.deepEqual([view.currency, view.rows[0].incomeMinor, view.rows[0].incomeMissing, view.rows[0].startMinor, view.rows[0].endMinor],
    ["RUB", null, true, null, null]);
});

const categories = categoryList([]);
const mandatoryOf = (rows: MandatoryRegion["rows"]): MandatoryRegion => ({ rows, totalMinor: "0", paidMinor: "0", leftMinor: "0", foreign: [] });
const row = (date: string, minor: string, fields: Partial<{ region: "ES" | "RU"; currency: string; category: string | null; sphere: string }> = {}) => ({
  account: fields.region === "RU" ? "tb" : "bbva", id: `${date}:${minor}`, date, minor, currency: fields.currency ?? (fields.region === "RU" ? "RUB" : "EUR"),
  region: fields.region ?? "ES", sphere: fields.sphere ?? "personal", category: fields.category ?? null,
});

test("сборка: месяцы без лимитов — среднее трат трёх полных месяцев «по среднему»; с лимитом — лимит; текущий — остаток", () => {
  const operations = [
    row("2026-09-10", "-30000", { category: "groceries" }), row("2026-10-10", "-45000", { category: "groceries" }),
    row("2026-11-10", "-60000", { category: "groceries" }), row("2026-12-02", "-10000", { category: "groceries" }),
    row("2026-09-25", "250000", { sphere: "business" }), row("2026-10-25", "300000", { sphere: "business" }), row("2026-11-25", "350000", { sphere: "business" }),
  ];
  const built = forecastMonths({ today: "2026-12-04", region: "ES", operations, categories, mandatoryRefs: new Set(),
    limits: [{ region: "ES", currency: "EUR", category: "groceries", from: "2027-02", minor: "50000" }],
    mandatory: new Map(), receipts: [], payslips: [] });
  assert.deepEqual(built.slice(0, 4).map(item => [item.month, item.budget.minor, item.budget.byAverage, item.income?.minor]), [
    // Average 45 000; December spent 10 000 → 35 000 left. Income average 300 000, nothing came yet.
    ["2026-12", "35000", true, "300000"], ["2027-01", "45000", true, "300000"], ["2027-02", "50000", false, "300000"], ["2027-03", "50000", false, "300000"],
  ]);
  assert.equal(built[1].budget.sources[0].label, "Среднее трат за 09.2026–11.2026");
});

test("сборка: счёт клиенту в своём месяце вместо среднего, просроченный — в текущем; обязательные и налоги — ожидаемые строки F1", () => {
  const operations = [row("2026-11-25", "300000", { sphere: "business" })];
  const mandatory = new Map([["2027-01", mandatoryOf([
    { key: "r", kind: "recurring", title: "Аренда", date: "2027-01-28", minor: "120000", minMinor: null, maxMinor: null, currency: "EUR", status: "expected",
      source: "category", subscriptionId: "rent", category: "housing", review: null, note: null },
    { key: "t", kind: "tax", title: "Модель 130 · IV квартал", date: "2027-01-30", minor: "185640", minMinor: null, maxMinor: null, currency: "EUR",
      status: "expected", source: null, subscriptionId: null, category: null, review: "needs_review", note: null },
    { key: "c", kind: "credit", title: "Кредитка", date: null, minor: null, minMinor: null, maxMinor: null, currency: "EUR", status: "decision",
      source: null, subscriptionId: null, category: null, review: null, note: null },
  ])]]);
  const built = forecastMonths({ today: "2026-12-04", region: "ES", operations, categories, mandatoryRefs: new Set(), limits: [], mandatory,
    receipts: [{ date: "2026-11-30", minor: "250000", label: "Счёт № 7" }, { date: "2027-02-14", minor: "310000", label: "Счёт № 8" }], payslips: [] });
  assert.deepEqual(built.slice(0, 3).map(item => [item.income?.minor, item.income?.sources.map(source => source.label)]), [
    ["250000", ["Счёт № 7"]], ["100000", ["Среднее поступлений за 09.2026–11.2026"]], ["310000", ["Счёт № 8"]],
  ]);
  assert.deepEqual([built[1].mandatory.minor, built[1].taxes.minor, built[1].taxes.sources[0].label], ["120000", "185640", "Модель 130 · IV квартал"]);
});

test("сборка России: зарплата по листкам — среднее к выплате трёх последних; без листков и поступлений — нет данных; евро в России не считаются", () => {
  const ru = forecastMonths({ today: "2026-12-04", region: "RU", categories, mandatoryRefs: new Set(), limits: [], mandatory: new Map(), receipts: [],
    operations: [row("2026-11-10", "500000", { region: "RU", currency: "EUR" })],
    payslips: [{ month: "2026-08", payableMinor: "9000000" }, { month: "2026-09", payableMinor: "15000000" }, { month: "2026-10", payableMinor: "15000000" },
      { month: "2026-11", payableMinor: "16500000" }] });
  assert.deepEqual([ru[1].income?.minor, ru[1].income?.sources[0].label], ["15500000", "Зарплата по листкам: среднее к выплате за 09.2026–11.2026"]);
  const empty = forecastMonths({ today: "2026-12-04", region: "RU", categories, mandatoryRefs: new Set(), limits: [], mandatory: new Map(), receipts: [],
    operations: [row("2026-11-10", "500000", { region: "RU", currency: "EUR" })], payslips: [] });
  assert.equal(empty[1].income, null);
});

test("EUR и RUB не складываются: рубли в Испании и евро в России не входят ни в поступления, ни в бюджет", () => {
  const operations = [
    row("2026-11-10", "300000"), row("2026-11-11", "9900000", { currency: "RUB" }), row("2026-11-12", "-6000000", { currency: "RUB", category: "groceries" }),
    row("2026-11-13", "-30000", { category: "groceries" }),
  ];
  const es = forecastMonths({ today: "2026-12-04", region: "ES", operations, categories, mandatoryRefs: new Set(), limits: [], mandatory: new Map(),
    receipts: [], payslips: [] });
  // 3 000 / 3 and 300 / 3: the rubles are not there.
  assert.deepEqual([es[1].income?.minor, es[1].budget.minor], ["100000", "10000"]);
  const view = forecastRegion({ region: "ES", opening: { minor: "0", lines: [] }, months: es, goals: [], cushionMinor: null });
  assert.equal(view.currency, "EUR");
});

const plain = (fields: { income: string; budget: string; exchange: ForecastMonthInput["exchange"] }): ForecastMonthInput[] => months.map(month => ({
  month, income: term(fields.income), mandatory: term("0"), taxes: term("0"), budget: { ...term(fields.budget), byAverage: false },
  exchange: fields.exchange, taxesMissing: [],
}));

test("обмен валюты: Россия 100 000 ₽ + 200 000 − 50 000 − обмен 120 000 → 130 000; Испания 1 000 € − 800 + 1 300 → 1 500; ноль — строки нет", () => {
  const ru = forecastRegion({ region: "RU", opening: { minor: "10000000", lines: [] }, goals: [], cushionMinor: null,
    months: plain({ income: "20000000", budget: "5000000", exchange: { minor: "-12000000", sources: [{ label: "Обмен валюты: по среднему", minor: "-12000000" }], byAverage: true } }) });
  assert.deepEqual([ru.rows[0].exchangeMinor, ru.rows[0].exchangeByAverage, ru.rows[0].endMinor, ru.rows[0].sources.exchange.length], ["-12000000", true, "13000000", 1]);
  const es = forecastRegion({ region: "ES", opening: { minor: "100000", lines: [] }, goals: [], cushionMinor: null,
    months: plain({ income: "0", budget: "80000", exchange: { minor: "130000", sources: [{ label: "Обмен валюты", minor: "130000" }], byAverage: false } }) });
  assert.deepEqual([es.rows[0].exchangeMinor, es.rows[0].endMinor], ["130000", "150000"]);
  const none = forecastRegion({ region: "ES", opening: { minor: "100000", lines: [] }, goals: [], cushionMinor: null,
    months: plain({ income: "0", budget: "80000", exchange: null }) });
  assert.deepEqual([none.rows[0].exchangeMinor, none.rows[0].sources.exchange, none.rows[0].endMinor], [null, [], "20000"]);
});

test("обмен валюты: среднее трёх полных месяцев (пришло − ушло) в валюте региона «по среднему»; «что если» — ₽ и € отдельно", () => {
  const operations = [
    row("2026-09-05", "-12000000", { region: "RU", sphere: "exchange" }), row("2026-10-05", "-12000000", { region: "RU", sphere: "exchange" }),
    row("2026-11-05", "-15000000", { region: "RU", sphere: "exchange" }), row("2026-11-07", "3000000", { region: "RU", sphere: "exchange" }),
    row("2026-11-09", "130000", { sphere: "exchange" }), row("2026-10-09", "-500", { sphere: "exchange", currency: "RUB" }),
  ];
  const ru = forecastMonths({ today: "2026-12-04", region: "RU", operations, categories, mandatoryRefs: new Set(), limits: [], mandatory: new Map(),
    receipts: [], payslips: [] });
  assert.deepEqual([ru[1].exchange?.minor, ru[1].exchange?.byAverage, ru[1].exchange?.sources[0].label],
    ["-12000000", true, "Обмен валюты: среднее за 09.2026–11.2026 (пришло − ушло)"]);
  const es = forecastMonths({ today: "2026-12-04", region: "ES", operations, categories, mandatoryRefs: new Set(), limits: [], mandatory: new Map(),
    receipts: [], payslips: [] });
  // 1 300 € in three months: 433,33 € a month; the rubles of an exchange in Spain are not there.
  assert.equal(es[1].exchange?.minor, "43333");
  const ruView = forecastRegion({ region: "RU", opening: { minor: "10000000", lines: [] }, goals: [], cushionMinor: null, months: ru },
    { region: "ES", income: null, oneOff: null, goal: null, exchange: { RU: "10000000", ES: "100000" } });
  assert.deepEqual([ruView.rows[1].exchangeMinor, ruView.rows[1].exchangeByAverage], ["-10000000", false]);
  const esView = forecastRegion({ region: "ES", opening: { minor: "0", lines: [] }, goals: [], cushionMinor: null, months: es },
    { region: "ES", income: null, oneOff: null, goal: null, exchange: { RU: "10000000", ES: "100000" } });
  assert.equal(esView.rows[1].exchangeMinor, "100000");
});

test("налоги будущих кварталов: авансы 130 −100 (не считается), 2 817,85 и 1 856,40 → апрель, июль, октябрь по 2 337,13 «по прошлым кварталам»", () => {
  const built = forecastMonths({ today: "2026-12-04", region: "ES", operations: [], categories, mandatoryRefs: new Set(), limits: [], mandatory: new Map(),
    receipts: [], payslips: [], pastTaxes: { m130: ["-10000", "281785", "185640"], m303: [] } });
  // (2 817,85 + 1 856,40) / 2 = 2 337,125 → half a cent up: 2 337,13.
  assert.deepEqual(built.map(item => [item.month, item.taxes.minor]).filter(([, minor]) => minor !== "0"),
    [["2027-04", "233713"], ["2027-07", "233713"], ["2027-10", "233713"]]);
  assert.deepEqual(built[4].taxes.sources, [{ label: "Модель 130 · I квартал 2027 — оценка по прошлым кварталам, ждёт бухгалтера", minor: "233713" }]);
  // 303 has no past quarters: the month says the tax is not counted.
  assert.deepEqual([built[4].taxesMissing, built[1].taxesMissing], [["Модель 303 · I квартал 2027"], []]);
});

test("налоги будущих кварталов: 303 к возмещению — как 0 и не в среднем; срок с настоящей строкой не оценивается; Россия без налогов", () => {
  const mandatory = new Map([["2027-04", mandatoryOf([
    { key: "130:2027-04-20", kind: "tax", title: "Модель 130 · I квартал", date: "2027-04-20", minor: "50000", minMinor: null, maxMinor: null, currency: "EUR",
      status: "expected", source: null, subscriptionId: null, category: null, review: "needs_review", note: null },
  ])]]);
  const built = forecastMonths({ today: "2026-12-04", region: "ES", operations: [], categories, mandatoryRefs: new Set(), limits: [], mandatory,
    receipts: [], payslips: [], pastTaxes: { m130: ["100000"], m303: ["-5000", "40000", "0", "60000"] } });
  assert.deepEqual(built[4].taxes.sources.map(source => [source.label, source.minor]), [
    ["Модель 130 · I квартал", "50000"], ["Модель 303 · I квартал 2027 — оценка по прошлым кварталам, ждёт бухгалтера", "50000"]]);
  const ru = forecastMonths({ today: "2026-12-04", region: "RU", operations: [], categories, mandatoryRefs: new Set(), limits: [], mandatory: new Map(),
    receipts: [], payslips: [], pastTaxes: { m130: ["100000"], m303: ["40000"] } });
  assert.ok(ru.every(item => item.taxes.minor === "0" && !item.taxesMissing?.length));
});

test("нет данных о поступлениях: остаток с этого месяца не считается и провал не объявляется; «что если» с доходом снимает пометку", () => {
  const input = { region: "RU" as const, opening: { minor: "10000000", lines: [] }, goals: [], cushionMinor: null,
    months: plain({ income: "0", budget: "3000000", exchange: null }).map(row => ({ ...row, income: null })) };
  const view = forecastRegion(input);
  assert.deepEqual([view.rows[0].startMinor, view.rows[0].endMinor, view.rows[3].endMinor, view.rows[3].negative, view.firstDip, view.incomeGap],
    ["10000000", null, null, false, null, "2026-12"]);
  const scenario = forecastRegion(input, { region: "RU", income: { from: "2026-12", percent: null, minor: "20000000" }, oneOff: null, goal: null });
  // 100 000 + 200 000 − 30 000 = 270 000 ₽.
  assert.deepEqual([scenario.rows[0].endMinor, scenario.rows[0].incomeMissing, scenario.incomeGap], ["27000000", false, null]);
});

test("бюджет без лимитов и без истории трат — «нет данных», а не «0 · по среднему»", () => {
  const built = forecastMonths({ today: "2026-12-04", region: "ES", operations: [], categories, mandatoryRefs: new Set(), limits: [], mandatory: new Map(),
    receipts: [], payslips: [] });
  assert.deepEqual([built[1].budget.minor, built[1].budget.byAverage, built[1].budget.missing], ["0", true, true]);
  const view = forecastRegion({ region: "ES", opening: { minor: "0", lines: [] }, months: built, goals: [], cushionMinor: null });
  assert.equal(view.rows[1].budgetMissing, true);
});

test("«что если» без данных о поступлениях: «нет данных» снимает только положительная сумма; вычитание и ±% оставляют пометку", () => {
  const input = { region: "RU" as const, opening: { minor: "10000000", lines: [] }, goals: [], cushionMinor: null,
    months: plain({ income: "0", budget: "3000000", exchange: null }).map(row => ({ ...row, income: null })) };
  for (const income of [{ from: "2026-12", percent: null, minor: "-500000" }, { from: "2026-12", percent: 50, minor: null }]) {
    const view = forecastRegion(input, { region: "RU", income, oneOff: null, goal: null });
    assert.deepEqual([view.rows[0].incomeMinor, view.rows[0].incomeMissing, view.rows[0].endMinor, view.incomeGap], [null, true, null, "2026-12"]);
  }
});
