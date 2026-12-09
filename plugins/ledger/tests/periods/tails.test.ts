// K3 tails (the K3a review, findings 1–5): the freezes of documents and dates in `frozen` — an issued invoice (F3), a
// filing's result (F9), a write-off and the threshold's closed dates (F11), the posted books (F12), a cash count — placed
// by their period, never raising its state; the first year by documents; a pending document in the period of its
// placement. Synthetic data; literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pendingMonth, periodStates, type PeriodSources } from "../../src/core/periods/state.ts";

const empty: PeriodSources = { today: "2026-12-08", months: [], closedYears: [], filings: [], archive: [], changed: [] };
const year = (view: ReturnType<typeof periodStates>, number: number) => view.years.find(row => row.year === number)!;

test("заморозки документов и дат — в frozen своего уровня; состояние периода они не поднимают", () => {
  const view = periodStates({ ...empty, documents: [
    { kind: "invoices", year: 2026, quarter: 3, month: null, label: "Счета выставлены: 2", on: "2026-09-28" },
    { kind: "filing_result", year: 2026, quarter: 3, month: null, label: "Модель 303: результат подачи внесён — 210,00 €", on: "2026-10-20" },
    { kind: "books", year: 2026, quarter: 3, month: null, label: "Книги: проведено записей 4", on: "2026-10-05" },
    { kind: "cash_count", year: 2026, quarter: 4, month: "2026-11", label: "Сверка наличных EUR на 15.11.2026", on: "2026-11-15" },
    { kind: "write_off", year: 2026, quarter: null, month: null, label: "Списание средства «Монитор» зафиксировано: сразу", on: "2026-10-05" },
  ] });
  const own = year(view, 2026);
  assert.equal(own.state, "open");
  assert.deepEqual(own.frozen, [{ kind: "write_off", label: "Списание средства «Монитор» зафиксировано: сразу", on: "2026-10-05" }]);
  const q3 = own.quarters.find(row => row.quarter === 3)!;
  assert.equal(q3.state, "open");
  assert.deepEqual(q3.frozen.map(row => row.kind), ["invoices", "filing_result", "books"]);
  const november = own.quarters.find(row => row.quarter === 4)!.months.find(row => row.month === "2026-11")!;
  assert.deepEqual([november.state, november.frozen], ["open", [{ kind: "cash_count", label: "Сверка наличных EUR на 15.11.2026", on: "2026-11-15" }]]);
});

test("правила порога (F11): закрытые даты — по последнему поданному 130, поданной 100 или закрытому году, в frozen каждого покрытого года", () => {
  const view = periodStates({ ...empty, today: "2027-02-10", closedYears: [{ year: 2025, reason: "closed", on: "2026-03-01" }],
    // K3d-3: a 130 is filed by its rows (written with its declaration since K3d-6a) — the closed date reads them.
    archive: [{ model: "130", year: 2026, quarter: 3 }], filings: [{ model: "130", year: 2026, quarter: 3, provisional: false, on: "2026-10-15", amendments: 0 }] });
  const label = (number: number) => year(view, number).frozen.filter(row => row.kind === "low_value").map(row => row.label);
  assert.deepEqual(label(2025), ["Правила порога escaso valor: даты по 31.12.2025 закрыты — новая версия начинается позже"]);
  assert.deepEqual(label(2026), ["Правила порога escaso valor: даты по 30.09.2026 закрыты — новая версия начинается позже"]);
  assert.deepEqual(label(2027), []);
  // The frozen dates raise no state: 2026 stays open, 2025 is closed by its year.
  assert.deepEqual([year(view, 2025).state, year(view, 2026).state], ["closed_year", "open"]);
});

test("первый год ленты — по документам: 2025 со счетами и без заморозок виден", () => {
  const view = periodStates({ ...empty, documentYears: [2025, 2026] });
  assert.deepEqual(view.years.map(row => row.year), [2026, 2025]);
  assert.deepEqual(year(view, 2025).quarters.map(row => [row.quarter, row.state]), [[1, "open"], [2, "open"], [3, "open"], [4, "open"]]);
});

test("непроведённый документ — в периоде своего размещения: исправление от 10.12 в III квартале — уровень квартала, не декабрь", () => {
  assert.equal(pendingMonth({ on: "2026-12-10", period: { year: 2026, quarter: 3 } }), null);
  assert.equal(pendingMonth({ on: "2026-08-14", period: { year: 2026, quarter: 3 } }), "2026-08");
  assert.equal(pendingMonth({ on: "2027-01-05", period: { year: 2026, quarter: 4 } }), null);
});
