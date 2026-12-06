// Tax audit, calendar (Ley 39/2015 art. 30.5; AEAT calendar 2026: «Hasta 1 febrero 2027 · Cuarto trimestre 2026: 303»): a
// deadline that falls on a Saturday, a Sunday or a national holiday moves to the next working day.
import assert from "node:assert/strict";
import { test } from "node:test";
import { filingDeadline, nextWorkingDay, periodFor } from "../../src/core/tax-forecast/calendar.ts";

const quarterly = (year: number, quarter: number) => filingDeadline(periodFor(year, quarter * 3, "quarterly"), "quarterly").dueOn;

test("IV квартал 2026: 30.01.2027 — суббота, срок 01.02.2027; IV квартал 2025 — 30.01.2026 (пятница) как есть", () => {
  assert.equal(quarterly(2026, 4), "2027-02-01");
  assert.equal(quarterly(2025, 4), "2026-01-30");
  assert.deepEqual([1, 2, 3].map(quarter => quarterly(2027, quarter)), ["2027-04-20", "2027-07-20", "2027-10-20"]);
  // 20.04.2030 — Saturday → Monday 22.04; 20.07.2030 — Saturday → 22.07.
  assert.deepEqual([1, 2].map(quarter => quarterly(2030, quarter)), ["2030-04-22", "2030-07-22"]);
});

test("рабочий день: выходные, государственные праздники и Страстная пятница", () => {
  assert.deepEqual(["2027-01-30", "2026-12-25", "2027-01-01", "2027-01-06", "2025-04-18", "2026-10-12", "2026-10-13"].map(nextWorkingDay),
    ["2027-02-01", "2026-12-28", "2027-01-04", "2027-01-07", "2025-04-21", "2026-10-13", "2026-10-13"]);
});
