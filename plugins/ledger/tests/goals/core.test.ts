import assert from "node:assert/strict";
import { test } from "node:test";
import type { Goal } from "../../src/core/goals/model.ts";
import { allocationError, type GoalBalance, contributionsLeft, cushionTarget, goalViews, requiredContribution } from "../../src/core/goals/progress.ts";

const goal = (fields: Partial<Goal> & Pick<Goal, "id">): Goal => ({
  title: "Цель", kind: "target", region: "ES", targetMinor: "600000", cushionMonths: null, deadline: null, account: "bbva",
  contributionMinor: null, allocatedMinor: null, startedOn: "2026-06-01", archived: false, ...fields,
});

test("расчётный взнос: 6 000 € к 30.06.2027, накоплено 1 500 € на 04.12.2026 → 4 500 € на 7 взносов = 642,86 → 650 €", () => {
  assert.equal(contributionsLeft("2026-12-04", "2027-06-30"), 7);
  assert.equal(requiredContribution({ region: "ES", remainingMinor: "450000", today: "2026-12-04", deadline: "2027-06-30" }), "65000");
  const [view] = goalViews({ today: "2026-12-04", goals: [goal({ id: "car", deadline: "2027-06-30", allocatedMinor: "150000" })],
    balances: new Map([["bbva", { currency: "EUR", minor: "900000", on: "2026-12-01" }]]), cushion: { ES: null, RU: null } });
  assert.deepEqual([view.savedMinor, view.leftMinor, view.contribution], ["150000", "450000", { minor: "65000", source: "computed" }]);
});

test("расчётный взнос в рублях — вверх до 1 000 ₽; без срока и без слова владельца — нет; слово владельца выше расчёта", () => {
  assert.equal(requiredContribution({ region: "RU", remainingMinor: "10000001", today: "2026-12-04", deadline: "2027-01-31" }), "5100000");
  assert.equal(requiredContribution({ region: "ES", remainingMinor: "450000", today: "2026-12-04", deadline: null }), null);
  const [view] = goalViews({ today: "2026-12-04", goals: [goal({ id: "car", deadline: "2027-06-30", allocatedMinor: "150000", contributionMinor: "50000" })],
    balances: new Map([["bbva", { currency: "EUR", minor: "900000", on: "2026-12-01" }]]), cushion: { ES: null, RU: null } });
  assert.deepEqual(view.contribution, { minor: "50000", source: "owner" });
});

test("подушка: N = 3, обязательные 1 524 € + бюджет 2 000 € → 10 572 €; бюджет 2 200 € → 11 172 €", () => {
  assert.equal(cushionTarget({ months: 3, mandatoryMinor: "152400", budgetMinor: "200000" }), "1057200");
  assert.equal(cushionTarget({ months: 3, mandatoryMinor: "152400", budgetMinor: "220000" }), "1117200");
  const cushion = goal({ id: "pillow", kind: "cushion", targetMinor: null, cushionMonths: 3, account: "savings" });
  const balances = new Map([["savings", { currency: "EUR", minor: "500000", on: "2026-12-01" }]]);
  const first = goalViews({ today: "2026-12-04", goals: [cushion], balances, cushion: { ES: { mandatoryMinor: "152400", budgetMinor: "200000" }, RU: null } });
  const later = goalViews({ today: "2026-12-04", goals: [cushion], balances, cushion: { ES: { mandatoryMinor: "152400", budgetMinor: "220000" }, RU: null } });
  assert.equal(first[0].targetMinor, "1057200");
  assert.equal(later[0].targetMinor, "1117200");
  // Alone on its account: the whole balance is the cushion's.
  assert.equal(first[0].savedMinor, "500000");
});

test("две цели на одном счёте с остатком 5 000 €: распределено 3 000 и 1 500 → накоплено 3 000 и 1 500, нераспределено 500", () => {
  const views = goalViews({ today: "2026-12-04", cushion: { ES: null, RU: null },
    goals: [goal({ id: "a", allocatedMinor: "300000" }), goal({ id: "b", allocatedMinor: "150000" })],
    balances: new Map([["bbva", { currency: "EUR", minor: "500000", on: "2026-12-01" }]]) });
  assert.deepEqual(views.map(row => [row.id, row.savedMinor, row.storage.unallocatedMinor]), [["a", "300000", "50000"], ["b", "150000", "50000"]]);
  assert.equal(allocationError("500000", ["300000", "150000"]), null);
  assert.equal(allocationError("500000", ["300000", "250000"]), "Распределено 5 500,00 больше остатка счёта 5 000,00.");
  assert.equal(allocationError(null, ["100"]), "У счёта нет остатка: распределять нечего.");
});

test("состояния: достигнута, срок прошёл, отстаёт по равномерному графику, идёт по плану; накоплено без остатка — нет данных", () => {
  const balances = new Map([["bbva", { currency: "EUR", minor: "100000", on: "2026-12-01" }]]);
  const views = goalViews({ today: "2026-12-04", cushion: { ES: null, RU: null }, balances: new Map<string, GoalBalance>([...balances,
    ["empty", { currency: "EUR", minor: null, on: null }]]), goals: [
    goal({ id: "done", targetMinor: "100000", account: "bbva", allocatedMinor: "100000" }),
    goal({ id: "late", deadline: "2026-11-30", account: "bbva", allocatedMinor: "0" }),
    // 01.06.2026 → 30.06.2027: 394 days, 186 gone; 6 000 × 186 / 394 = 2 832,48 > 0 saved.
    goal({ id: "behind", deadline: "2027-06-30", account: "bbva", allocatedMinor: "0" }),
    goal({ id: "fine", deadline: "2027-06-30", startedOn: "2026-12-04", account: "empty" }),
  ] });
  assert.deepEqual(views.map(row => [row.id, row.state, row.savedMinor, row.expectedByTodayMinor]), [
    ["done", "reached", "100000", null], ["late", "overdue", "0", "600000"], ["behind", "behind", "0", "283248"], ["fine", "on_track", null, "0"],
  ]);
});

test("рубли и евро не складываются: цель RU на счёте RUB видит только рубли", () => {
  const views = goalViews({ today: "2026-12-04", cushion: { ES: null, RU: null },
    goals: [goal({ id: "ru", region: "RU", targetMinor: "10000000", account: "tb" })],
    balances: new Map([["tb", { currency: "RUB", minor: "2500000", on: "2026-12-01" }]]) });
  assert.deepEqual([views[0].currency, views[0].savedMinor], ["RUB", "2500000"]);
});
