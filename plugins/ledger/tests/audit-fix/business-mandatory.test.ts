// Audit (installed version) № 7: one bank charge of a mandatory business subscription lowers «свободно» once.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mandatoryMonth, mandatoryRefs, type RecurringPayment } from "../../src/core/budget/mandatory.ts";
import { budgetMonth } from "../../src/core/budget/month.ts";
import { categoryList } from "../../src/core/personal/categories.ts";

test("облачный сервис 100 € в месяц, сфера «Бизнес», обязательный: в декабре «Свободно» −100 €, autónomo показывает 100 €", () => {
  const categories = categoryList([]);
  const charges = ["2026-10-05", "2026-11-05", "2026-12-05"].map(date => ({ account: "bbva", id: `cloud-${date}`, date, minor: "-10000" }));
  const recurring: RecurringPayment[] = [{ id: "cloud", title: "Облачный сервис", region: "ES", currency: "EUR", period: "month", nextDate: "2027-01-05",
    expectedMinor: "10000", category: "subscriptions", owner: true, operations: charges }];
  const operations = charges.map(row => ({ ...row, currency: "EUR", region: "ES" as const, sphere: "business", category: "subscriptions" }));
  const mandatory = mandatoryMonth({ month: "2026-12", today: "2026-12-21", categories, recurring, taxes: [], credits: [] });
  const view = budgetMonth({ month: "2026-12", today: "2026-12-21", categories, operations, limits: [], mandatory,
    mandatoryRefs: mandatoryRefs(recurring, categories) });
  assert.equal(view.ES.mandatory.paidMinor, "10000");
  assert.deepEqual(view.ES.autonomo, { minor: "10000", count: 1 });
  assert.equal(view.ES.freeMinor, "-10000");
  assert.deepEqual(view.ES.freeLines.map(line => [line.key, line.minor]),
    [["income", "0"], ["mandatory", "-10000"], ["budget", "0"], ["outside", "0"], ["autonomo", "0"]]);
});
