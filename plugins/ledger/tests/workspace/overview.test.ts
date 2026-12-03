import assert from "node:assert/strict";
import { test } from "node:test";
import { closeStepOf, expenseTotals, overviewMonths } from "../../src/core/workspace/overview.ts";

test("месяцы обзора: выбранный и пять предыдущих, через границу года", () => {
  assert.deepEqual(overviewMonths("2026-02"), ["2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02"]);
});

test("расходы: валюта договора по месяцам, другая валюта выбранного месяца отдельно", () => {
  const rows = [
    { date: "2026-11-03", minor: "120000", currency: "EUR" },
    { date: "2026-11-20", minor: "65000", currency: "EUR" },
    { date: "2026-11-21", minor: "990000", currency: "RUB" },
    { date: "2026-10-01", minor: "248000", currency: "EUR" },
    { date: "2026-10-02", minor: "1000", currency: "USD" },
    { date: "2026-04-30", minor: "777", currency: "EUR" },
  ];
  assert.deepEqual(expenseTotals(rows, "EUR", ["2026-10", "2026-11"], "2026-11"), {
    spent: new Map([["2026-10", 248000n], ["2026-11", 185000n]]),
    other: [{ currency: "RUB", minor: "990000" }],
  });
});

test("шаг незакрытого месяца по проверкам", () => {
  const checks = (open: string[]) => ["time", "meetings", "expenses", "bank"].map(id => ({ id, completed: !open.includes(id) }));
  assert.equal(closeStepOf(3, checks(["time"])), "closed");
  assert.equal(closeStepOf(null, checks(["time", "meetings"])), "time");
  assert.equal(closeStepOf(null, checks(["meetings", "bank"])), "meetings");
  assert.equal(closeStepOf(null, checks(["bank"])), "calculation");
  assert.equal(closeStepOf(null, checks([])), "calculation");
});

test("общие расходы: только autónomo своего предпринимателя; при нескольких клиентах — не распределены", async () => {
  const { generalShare } = await import("../../src/core/workspace/overview.ts");
  const autonomo = [{ business: "biz", client: "a" }, { business: "biz", client: "b" }];
  assert.equal(generalShare({ contour: "autonomo", business: "biz", client: "a", autonomo }), "unallocated");
  assert.equal(generalShare({ contour: "autonomo", business: "biz", client: "a", autonomo: [autonomo[0]] }), "included");
  assert.equal(generalShare({ contour: "employment", business: "biz", client: "e", autonomo }), "hidden");
  // Autónomo clients of two businesses: the expenses are no one's to bear, but every autónomo client sees them apart.
  assert.equal(generalShare({ contour: "autonomo", business: "other", client: "x", autonomo: [...autonomo, { business: "other", client: "x" }] }), "unassigned");
  assert.equal(generalShare({ contour: "autonomo", business: "biz", client: "a", autonomo: [...autonomo, { business: "other", client: "x" }] }), "unassigned");
  assert.equal(generalShare({ contour: "autonomo", business: "biz", client: "z", autonomo: [...autonomo, { business: "other", client: "x" }] }), "hidden");
});
