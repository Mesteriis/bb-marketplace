import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateDirect } from "../../src/core/billing/calculation.ts";
import type { Rate } from "../../src/core/registry/model.ts";
import type { CalendarEntry } from "../../src/core/time/contract.ts";

const work = (seconds: number, day: string, projectId = "web"): CalendarEntry => ({
  day, seconds, startedAt: `${day}T08:00:00Z`, origin: "jira", state: "submitted",
  target: { projectId, contractId: "es", taskId: projectId, jira: null },
  jira: { instance: "test", issueKey: "TEST-1" }, remoteId: `${projectId}-${day}`,
  localId: null, needsReview: false,
});
const input = {
  month: "2026-11", contractId: "es", versionId: "es-v1", currency: "EUR", compensations: [],
  calendar: {
    from: "2026-11-01", through: "2026-11-30", readyToClose: true, totalSeconds: 10000,
    entries: [work(3600, "2026-11-02"), work(5400, "2026-11-03"), work(1000, "2026-11-04")],
  },
};
const rateOn = ({ projectId }: { projectId: string }): Rate => ({
  kind: "rate", id: projectId, projectId, contractId: "es", currency: "EUR", unit: "hour",
  minor: "4550", source: "Реестр", startsOn: "2026-11-01", endsBefore: null,
});

test("округляет сумму проекта после сложения списаний", () => {
  const result = calculateDirect(input, rateOn);
  assert.equal(result.kind, "calculated_direct");
  assert.equal(result.lines[0]?.minor, "12639");
  assert.equal(result.lines[0]?.rates[0]?.seconds, 10000);
  assert.equal(result.totalMinor, "12639");
});

test("округляет половину вверх отдельно по каждому проекту", () => {
  const result = calculateDirect({ ...input, calendar: {
    ...input.calendar, totalSeconds: 72, entries: [work(36, "2026-11-02"), work(36, "2026-11-02", "api")],
  } }, rateOn);
  assert.deepEqual(result.lines.map(({ projectId, minor }) => [projectId, minor]), [["api", "46"], ["web", "46"]]);
  assert.equal(result.totalMinor, "92");
});

test("отклоняет ставку в другой валюте", () => {
  assert.throws(() => calculateDirect(input, query => ({ ...rateOn(query), currency: "USD" })),
    { code: "invalid", message: "Ставка проекта web задана не в валюте договора." });
});

test("две половины в одном проекте складываются до округления", () => {
  const result = calculateDirect({ ...input, calendar: {
    ...input.calendar, totalSeconds: 72, entries: [work(36, "2026-11-02"), work(36, "2026-11-03")],
  } }, rateOn);
  assert.equal(result.lines[0]?.minor, "91");
  assert.equal(result.totalMinor, "91");
});

const compensation = {
  projectId: "web", expenseId: "test-expense", eurMinor: "350", basis: "Согласовано", originals: [],
  expense: { projectId: "web", id: "test-expense", currency: "USD", minor: "500",
    date: "2026-11-02", supplier: "Service", category: "ai_subscription" as const, basis: "Подписка" },
};

test("добавляет к услугам согласованную компенсацию в евроцентах", () => {
  const result = calculateDirect({ ...input, compensations: [compensation] }, rateOn);
  assert.equal(result.servicesMinor, "12639");
  assert.equal(result.compensationMinor, "350");
  assert.equal(result.totalMinor, "12989");
});

test("договор в USD рассчитывает услуги и отклоняет компенсацию", () => {
  const usd = { ...input, currency: "USD" };
  const usdRateOn: typeof rateOn = query => ({ ...rateOn(query), currency: "USD" });
  assert.equal(calculateDirect(usd, usdRateOn).totalMinor, "12639");
  assert.throws(() => calculateDirect({ ...usd, compensations: [compensation] }, usdRateOn),
    { code: "invalid", message: "Компенсации доступны только для договора в EUR." });
});
