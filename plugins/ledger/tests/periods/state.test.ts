// K3a: the one state of the periods and its guard, by literals — each state of a month, a quarter and a year, each
// disagreement between the freezes (spec docs/specs/2026-12-08-period-close-design.md §1, §3). Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { periodChecks, periodStates, type PeriodSources } from "../../src/core/periods/state.ts";

const empty: PeriodSources = { today: "2026-12-08", months: [], closedYears: [], filings: [], archive: [], changed: [] };
const states = (view: ReturnType<typeof periodStates>, year: number) => {
  const own = view.years.find(row => row.year === year)!;
  return [own.state, own.quarters.map(q => [q.quarter, q.state, q.months.map(m => [m.month, m.state])])];
};

test("K3a: без заморозок — год 2026 открыт, кварталы I–IV и месяцы до сегодняшнего (12.2026) открыты", () => {
  const view = periodStates(empty);
  assert.deepEqual(view.years.map(row => row.year), [2026]);
  const [state, quarters] = states(view, 2026) as [string, [number, string, [string, string][]][]];
  assert.equal(state, "open");
  assert.deepEqual(quarters.map(q => [q[0], q[1], q[2].length]), [[1, "open", 3], [2, "open", 3], [3, "open", 3], [4, "open", 3]]);
});

test("K3a: месяц с закрытым расчётом — «closed» с договором и днём; квартал остаётся открытым", () => {
  const view = periodStates({ ...empty, months: [{ month: "2026-10", contract: "deal", state: "issued", closedOn: "2026-11-02" }] });
  const q4 = view.years[0].quarters.find(q => q.quarter === 4)!;
  assert.deepEqual([q4.state, q4.months.map(m => [m.month, m.state])], ["open", [["2026-10", "closed"], ["2026-11", "open"], ["2026-12", "open"]]]);
  assert.deepEqual(q4.months[0].frozen, [{ kind: "month_close", label: "Расчёт месяца закрыт · deal · счёт выставлен", on: "2026-11-02" }]);
});

test("K3a: подана 303 за III квартал — квартал и его месяцы «filed»; 349 одна квартал не подаёт; предварительный список — «filed» с пометкой", () => {
  const view = periodStates({ ...empty, filings: [
    { model: "303", year: 2026, quarter: 3, provisional: false, on: "2026-10-20", amendments: 1 },
    { model: "349", year: 2026, quarter: 2, provisional: false, on: "2026-07-20", amendments: 0 },
    { model: "130", year: 2026, quarter: 1, provisional: true, on: null, amendments: 0 },
  ], archive: [{ model: "303", year: 2026, quarter: 3 }] });
  const quarters = view.years[0].quarters;
  assert.deepEqual(quarters.map(q => [q.quarter, q.state]), [[1, "filed"], [2, "open"], [3, "filed"], [4, "open"]]);
  assert.deepEqual(quarters[2].months.map(m => m.state), ["filed", "filed", "filed"]);
  assert.deepEqual(quarters[2].frozen, [{ kind: "filing", label: "Модель 303: подача записана, rectificativa: 1", on: "2026-10-20" },
    { kind: "archive", label: "Модель 303 в архиве AEAT", on: null }]);
  assert.deepEqual(quarters[0].frozen, [{ kind: "filing", label: "Модель 130: предварительный список (в архиве AEAT декларация есть, подача не записана)", on: null, provisional: true }]);
});

test("K3a: год 2025 закрыт моделью 100 — год, кварталы и месяцы «closed_year»; «по действующему правилу было бы» — изменение года", () => {
  const view = periodStates({ ...empty, closedYears: [{ year: 2025, reason: "filed_100", on: "2026-06-30" }], archive: [{ model: "100", year: 2025, quarter: null }],
    changed: [{ kind: "rule", text: "По действующему правилу было бы 1 000,00 €.", document: null, year: 2025, quarter: null, month: null },
      { kind: "after_filing", text: "После подачи 303: …", document: "purchase:a", year: 2026, quarter: 3, month: null },
      { kind: "books_pending", text: "Документ sale:x не проведён.", document: "sale:x", year: 2026, quarter: 4, month: "2026-11" }] });
  assert.deepEqual(view.years.map(row => [row.year, row.state]), [[2026, "open"], [2025, "closed_year"]]);
  const y2025 = view.years[1];
  assert.ok(y2025.quarters.every(q => q.state === "closed_year" && q.months.every(m => m.state === "closed_year")));
  // K3 tails: the threshold's versions closed through the year's end (F11), said among its freezes.
  assert.deepEqual(y2025.frozen.map(f => f.label), ["Год закрыт: модель 100 в архиве AEAT", "Модель 100 в архиве AEAT",
    "Правила порога escaso valor: даты по 31.12.2025 закрыты — новая версия начинается позже"]);
  assert.deepEqual(y2025.changed, [{ kind: "rule", text: "По действующему правилу было бы 1 000,00 €.", document: null }]);
  assert.deepEqual(view.years[0].quarters[2].changed.map(c => c.document), ["purchase:a"]);
  assert.deepEqual(view.years[0].quarters[3].months[1].changed.map(c => c.document), ["sale:x"]);
});

test("K3a, страж: без несогласованностей — ok; каждая несогласованность — находка с названием периода", () => {
  assert.deepEqual(periodChecks(empty), { ok: true, findings: [] });
  const check = periodChecks({ ...empty,
    archive: [{ model: "100", year: 2025, quarter: null }, { model: "130", year: 2026, quarter: 1 }, { model: "303", year: 2026, quarter: 2 }],
    filings: [{ model: "303", year: 2026, quarter: 3, provisional: false, on: "2026-10-20", amendments: 0 }],
    months: [{ month: "2026-08", contract: "deal", state: "draft", closedOn: "2026-09-01" }, { month: "2026-09", contract: "deal", state: "issued", closedOn: "2026-11-05" }] });
  assert.deepEqual(check.findings, [
    { period: "2025", text: "Модель 100 за 2025 в архиве AEAT, а год в Ledger не закрыт: снимок года не зафиксирован." },
    { period: "I квартал 2026", text: "Модель 130 за I квартал 2026 в архиве AEAT, а строки вычетов квартала не зафиксированы: Ledger считает квартал живыми строками." },
    { period: "II квартал 2026", text: "Модель 303 за II квартал 2026 в архиве AEAT, а состава подачи в Ledger нет: размещение считает квартал открытым." },
    { period: "III квартал 2026", text: "Подача 303 за III квартал 2026 записана, а декларации в архиве AEAT нет: дата закрытия (выпуск исправлений, правила) её не видит." },
    { period: "2026-08", text: "Месяц 2026-08 (deal): расчёт закрыт, счёт — черновик, а III квартал 2026 подан: счёт за закрытый период не выпущен." },
    { period: "2026-09", text: "Месяц 2026-09 (deal) закрыт 05.11.2026 — после подачи III квартал 2026 20.10.2026: расчёт месяца изменён после подачи." },
  ]);
  assert.equal(check.ok, false);
});
