import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareInvoicePdf } from "../../src/adapters/bb/billing/pdf.ts";
import { calculation } from "../../src/core/billing/contracts.ts";
import { calculateDirect, calculateItq } from "../../src/core/billing/calculation.ts";
import type { CalendarEntry } from "../../src/core/time/contract.ts";
import type { Rate } from "../../src/core/registry/model.ts";

const work = (projectId: string, day: string, seconds = 3600): CalendarEntry => ({
  day, seconds, startedAt: `${day}T08:00:00Z`, origin: "jira", state: "submitted",
  target: { projectId, contractId: "itq", taskId: projectId, jira: null },
  jira: { instance: "test", issueKey: "TEST-1" }, remoteId: `${projectId}-${day}`, localId: null, needsReview: false,
});
const official = {
  status: "official" as const, date: "2026-11-30", source: "ЦБ РФ", calendarSource: "Рабочий календарь",
  baseCurrency: "RUB" as const, rates: {
    RUB: { nominal: 1, value: "1" }, EUR: { nominal: 10, value: "980" }, USD: { nominal: 1, value: "90" },
  },
};
const contract = { contractId: "itq", versionId: "v-july", source: "Договор ITQ", eurSurcharge: "2", surchargeSource: "Июльское соглашение", issuanceChannel: "accounting" };
const input = (entries: CalendarEntry[]) => ({
  month: "2026-11", contract, calendar: {
    from: "2026-11-01", through: "2026-11-30", entries, readyToClose: true, totalSeconds: entries.length * 3600,
  }, fx: official, compensations: [],
});
const registry = ({ projectId, on }: { projectId: string; on: string }): Rate => ({
  kind: "rate", id: projectId === "BE" && on >= "2026-11-20" ? "be-new" : projectId,
  contractId: "itq", projectId, startsOn: on, endsBefore: null, currency: "RUB", unit: "hour",
  minor: projectId === "BE" ? on >= "2026-11-20" ? "310000" : "290000" : "320000", source: "Реестр",
});

test("два часа по разным проектам дают 6 100 ₽ и 61 EUR при договорном курсе 100", () => {
  const result = calculateItq(input([work("BE", "2026-11-02"), work("gold", "2026-11-02")]), registry);
  assert.deepEqual(result.lines.map(row => [row.projectId, row.rubMinor]), [["BE", "290000"], ["gold", "320000"]]);
  assert.equal(result.servicesRubMinor, "610000");
  assert.equal(result.servicesEurMinor, "6100");
  assert.deepEqual(result.fx.rates.EUR, { nominal: 10, value: "980" });
});

test("смена тарифа внутри месяца сохраняет обе применённые ставки", () => {
  const result = calculateItq(input([work("BE", "2026-11-02"), work("BE", "2026-11-20")]), registry);
  assert.deepEqual(result.lines[0]?.rates.map(row => row.rate.id), ["BE", "be-new"]);
  assert.equal(result.servicesRubMinor, "600000");
});

test("закрытие требует подтверждённого курса, готового календаря и тарифа каждого списания", () => {
  const data = input([work("BE", "2026-11-02")]);
  assert.throws(() => calculateItq({ ...data, fx: { status: "manual_confirmation_required", reason: "unconfirmed_calendar" } }, registry), /подтверждени/u);
  assert.throws(() => calculateItq({ ...data, calendar: { ...data.calendar, readyToClose: false } }, registry), /календар/iu);
  assert.throws(() => calculateItq(data, () => null), /ставк/u);
});


test("схема расчёта читает снимок прежнего формата целиком", () => {
  const snapshot = {
    kind: "calculated", month: "2026-11", contract, fx: official,
    effectiveEurRate: { numerator: "1000", denominator: "10" },
    lines: [], compensations: [], servicesRubMinor: "0", servicesEurMinor: "0",
    compensationEurMinor: "900", totalEurMinor: "900",
  };
  assert.deepEqual(calculation.parse(JSON.parse(JSON.stringify(snapshot))), snapshot);
});

test("черновик без пересчёта показывает целые иены для ставки и суммы", () => {
  const { month, calendar } = input([work("BE", "2026-11-02")]);
  const result = calculateDirect({
    month, calendar, contractId: "itq", versionId: "v-july", currency: "JPY", compensations: [],
  }, query => ({ ...registry(query), currency: "JPY", minor: "4550" }));
  const pdf = prepareInvoicePdf(result, 1).toString("ascii");
  assert.match(pdf, /3600 sec at JPY 4550\/h/);
  assert.match(pdf, /Total: JPY 4550\)/);
});

test("черновик другого договора не блокирует выбранный при полном ответе Jira", () => {
  const row = work("BE", "2026-11-02");
  const data = input([row, { ...row, state: "draft", needsReview: true, target: { ...row.target!, contractId: "other" } }]);
  const calendar = { ...data.calendar, readyToClose: false, jiraComplete: true };
  assert.equal(calculateItq({ ...data, calendar }, registry).totalEurMinor, "2900");
  assert.throws(() => calculateItq({ ...data, calendar: { ...calendar, jiraComplete: false } }, registry), /Календарь/);
});
