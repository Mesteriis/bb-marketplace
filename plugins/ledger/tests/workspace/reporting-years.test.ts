import assert from "node:assert/strict";
import { test } from "node:test";
import { openArchivePeriods, taxPlanningView } from "../../src/core/workspace/reporting-years.ts";

const dates = ["2026-03-31", "2026-06-30", "2026-09-30", "2026-12-31", "2027-03-31"];
const entry = (forecastId: string, through: string, dueOn: string) => ({ forecastId, period: { through }, deadline: { dueOn } });

test("налоги в январе: 4T прошлого года виден сразу, ещё не рассчитанный", () => {
  assert.deepEqual(taxPlanningView({ dates, year: 2027, today: "2027-01-12", entries: [], overdue: [] }),
    { periods: ["2026-12-31", "2027-03-31"], deadlines: [] });
});

test("налоги: прошлый год виден, пока его срок не прошёл или просрочен, затем уходит", () => {
  const entries = [entry("q3", "2026-09-30", "2026-10-20"), entry("q4", "2026-12-31", "2027-01-30"), entry("q1", "2027-03-31", "2027-04-20")];
  assert.deepEqual(taxPlanningView({ dates, year: 2027, today: "2027-01-12", entries, overdue: [] }), {
    periods: ["2026-12-31", "2027-03-31"],
    deadlines: [entry("q4", "2026-12-31", "2027-01-30"), entry("q1", "2027-03-31", "2027-04-20")],
  });
  // An overdue 3T keeps its year in view and its deadline in the table, whatever year is chosen.
  assert.deepEqual(taxPlanningView({ dates, year: 2027, today: "2027-02-10", entries, overdue: ["q3"] }), {
    periods: ["2026-09-30", "2027-03-31"],
    deadlines: [entry("q3", "2026-09-30", "2026-10-20"), entry("q1", "2027-03-31", "2027-04-20")],
  });
  assert.deepEqual(taxPlanningView({ dates, year: 2027, today: "2027-05-02", entries, overdue: [] }),
    { periods: ["2027-03-31"], deadlines: [] });
});

test("налоги: выбранный прошлый год — только его периоды, сроки те же", () => {
  const entries = [entry("q1", "2027-03-31", "2027-04-20")];
  assert.deepEqual(taxPlanningView({ dates, year: 2026, today: "2027-01-12", entries, overdue: [] }), {
    periods: ["2026-03-31", "2026-06-30", "2026-09-30", "2026-12-31"],
    deadlines: [entry("q1", "2027-03-31", "2027-04-20")],
  });
});

const period = (id: string, year: number, code: string) => ({ kind: "period" as const, id, taxpayerId: "biz", year, code });

test("архив AEAT: незакрытые периоды прошлого года видны вместе с текущим годом", () => {
  const periods = [period("p3", 2026, "3T"), period("p4", 2026, "4T"), period("n1", 2027, "1T")];
  assert.deepEqual(openArchivePeriods({ periods, year: 2027, today: "2027-01-12", closed: ["p3"] }).map(row => row.id), ["p4", "n1"]);
  assert.deepEqual(openArchivePeriods({ periods, year: 2027, today: "2027-03-01", closed: ["p3", "p4"] }).map(row => row.id), ["n1"]);
  assert.deepEqual(openArchivePeriods({ periods, year: 2026, today: "2027-01-12", closed: [] }).map(row => row.id), ["p3", "p4"]);
});
