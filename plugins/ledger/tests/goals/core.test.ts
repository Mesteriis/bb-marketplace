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

test("одна цель на счёте: накоплено = min(остаток, сумма цели) — 6 000 € из 50 000 €, достигнута; подушка не больше своей суммы", () => {
  const views = goalViews({ today: "2026-12-04", cushion: { ES: null, RU: { mandatoryMinor: "6000000", budgetMinor: "3000000" } },
    goals: [goal({ id: "car" }), goal({ id: "pillow", region: "RU", kind: "cushion", targetMinor: null, cushionMonths: 3, account: "tb" })],
    balances: new Map([["bbva", { currency: "EUR", minor: "5000000", on: "2026-12-01" }], ["tb", { currency: "RUB", minor: "50000000", on: "2026-12-01" }]]) });
  assert.deepEqual(views.map(row => [row.id, row.savedMinor, row.state, row.contribution?.minor]),
    [["car", "600000", "reached", "0"], ["pillow", "27000000", "reached", "0"]]);
});

test("остаток ниже распределённого: 3 000 + 1 500 € при остатке 1 000 € → накоплено уменьшено пропорционально, в сумме 1 000 €, с пометкой", () => {
  const views = goalViews({ today: "2026-12-04", cushion: { ES: null, RU: null },
    goals: [goal({ id: "a", allocatedMinor: "300000" }), goal({ id: "b", allocatedMinor: "150000" })],
    balances: new Map([["bbva", { currency: "EUR", minor: "100000", on: "2026-12-01" }]]) });
  // 1 000 × 3 000 / 4 500 = 666,666… → 666,66 and 333,33; the cent left goes to the first goal.
  assert.deepEqual(views.map(row => [row.id, row.savedMinor, row.storage.over]), [["a", "66667", true], ["b", "33333", true]]);
  assert.equal(views[0].note, "На счёте меньше, чем распределено: 3 500,00 — накоплено уменьшено пропорционально.");
  // An allocation above the goal's sum counts only the sum.
  const capped = goalViews({ today: "2026-12-04", cushion: { ES: null, RU: null }, goals: [goal({ id: "a", targetMinor: "100000", allocatedMinor: "300000" }),
    goal({ id: "b", allocatedMinor: "100000" })], balances: new Map([["bbva", { currency: "EUR", minor: "500000", on: "2026-12-01" }]]) });
  assert.deepEqual(capped.map(row => row.savedMinor), ["100000", "100000"]);
});

test("подсказки: срок прошёл — «задайте новый»; подушка без бюджета — «задайте лимиты или обязательные платежи»", () => {
  const views = goalViews({ today: "2026-12-04", cushion: { ES: null, RU: null }, balances: new Map([["bbva", { currency: "EUR", minor: "0", on: "2026-12-01" }]]),
    goals: [goal({ id: "late", deadline: "2026-11-30" }), goal({ id: "pillow", kind: "cushion", targetMinor: null, cushionMonths: 3, account: "bbva2" })] });
  assert.deepEqual(views.map(row => row.note), ["Срок прошёл: задайте новый.", "Подушке не из чего считаться: задайте лимиты или обязательные платежи."]);
});

test("нераспределено — от накопленного с пределом суммы цели: 3 000 € на цель в 1 000 € и 500 € другой цели при остатке 10 000 € → 8 500 €", () => {
  const views = goalViews({ today: "2026-12-04", cushion: { ES: null, RU: null },
    goals: [goal({ id: "a", targetMinor: "100000", allocatedMinor: "300000" }), goal({ id: "b", allocatedMinor: "50000" })],
    balances: new Map([["bbva", { currency: "EUR", minor: "1000000", on: "2026-12-01" }]]) });
  assert.deepEqual(views.map(row => [row.id, row.savedMinor, row.storage.unallocatedMinor, row.storage.over]),
    [["a", "100000", "850000", false], ["b", "50000", "850000", false]]);
});
