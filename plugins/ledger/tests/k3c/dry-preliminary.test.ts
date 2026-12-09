// K3c-1, move 2: the rules outside the table §6.4 that wait for the owner (questions 3, 5, 6 of §6.8), in dry mode by the
// recommended variant (a refusal) — a line «отказал бы» marked preliminary, the write as before. Literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { dryLines } from "../../src/adapters/bb/periods/dry.ts";
import { createTimeStore } from "../../src/adapters/bb/time/store.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { closedMonth, invoiceOfMonth } from "../invoices/stand.ts";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
const lines = (s: Stand) => dryLines(s.bb.storage.database() as any).map(row => [row.action, row.day, row.period, row.state, row.path, row.preliminary ?? null, row.text]);
const closeThird = async (s: Stand) => {
  const preview = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await s.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: preview.token });
};

test("вопрос 5: перезакрытие месяца, уже выставленного в счёт, — версия 2 записана, строка «отказал бы» предварительная", async t => {
  const s = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await closedMonth(s);
  await s.startEmptyYear(2026);
  await invoiceOfMonth(s);
  createTimeStore(s.bb.storage.database() as unknown as ImportDatabase).insert({ id: "w2", source: "manual", sourceId: null, state: "submitted", remoteId: null,
    target: { projectId: "proj", contractId: "deal", taskId: "task", jira: null }, startedAt: "2026-11-20T08:00:00Z", seconds: 3600, comment: "" });
  const preview = await s.call("billing.preview", { contractId: "deal", month: "2026-11", compensations: [] });
  const closed = await s.call("billing.close", { contractId: "deal", month: "2026-11", compensations: [], expectedVersion: 1, expectedDigest: preview.digest });
  assert.equal(closed.version, 2);
  assert.deepEqual(lines(s), [["billing.reclose", "2026-11-01", "ноябрь 2026", "invoiced", "Исправление счёта", true,
    "Расчёт месяца ноябрь 2026 по договору deal уже в выставленном счёте: перезакрытие пишет версию 2, а счёт остаётся на прежней. K3c отказал бы — счёт исправляется rectificativa. Правило предварительное: ждёт решения владельца."]]);
  // K3c-1 review, item 7: the mark reaches the screen — the line stands at IV quarter with «правило предварительное».
  const page = await s.call("periods.dry", { year: 2026, quarter: 4, after: null, limit: 50 });
  assert.deepEqual([page.total, page.lines.map((row: any) => [row.action, row.path, row.preliminary ?? null])], [1, [["billing.reclose", "Исправление счёта", true]]]);
});

test("вопрос 3: критерий дохода года, в котором III квартал закрыт без подачи, — сохранён, строка «отказал бы» предварительная; без закрытого квартала — нет", async t => {
  const s = await settlementStand(t, [], "2026-10-05T10:00:00Z");
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "cash" });
  assert.deepEqual(lines(s), []);
  await closeThird(s);
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual" });
  assert.equal((await s.call("irpf.settings", { year: 2026 })).incomeCriterion, "accrual");
  assert.deepEqual(lines(s), [["year.settings", "2026-01-01", "2026 год", "closed", "Решение бухгалтера", true,
    "В 2026 году III квартал закрыт: смена критерия дохода, ставки аванса, удержаний или решения о России задним числом меняет его. K3c отказал бы. Правило предварительное: ждёт решения владельца."]]);
});

test("вопрос 6: пояс Europe/Moscow → UTC переносит запись 01.10 01:30 (Москва) в 30.09 закрытого III квартала — строка; без переноса месяца — нет", async t => {
  const s = await settlementStand(t, [], "2026-10-05T10:00:00Z");
  await closeThird(s);
  const time = createTimeStore(s.bb.storage.database() as unknown as ImportDatabase);
  // 30.09 22:30 UTC: in Moscow 01.10 01:30; in UTC still 30.09. 15.10 08:00 UTC: the same day in both.
  for (const [id, startedAt] of [["edge", "2026-09-30T22:30:00Z"], ["inside", "2026-10-15T08:00:00Z"]]) time.insert({ id, source: "manual", sourceId: null,
    state: "submitted", remoteId: null, target: { projectId: "proj", contractId: "deal", taskId: "task", jira: null }, startedAt, seconds: 3600, comment: "" });
  // The stand's card (tests/settlements/fixture.ts) with a zone of its own.
  await s.call("registry.update", { kind: "business", id: "biz", name: "Синтетический предприниматель", taxId: "X1234567L",
    address: "Calle Sintética 1, 46001 València", timeZone: "UTC" });
  assert.deepEqual(lines(s), [["business.timezone", "2026-10-01", "2026 год", "closed", "Решение владельца", true,
    "Смена часового пояса Europe/Moscow → UTC переносит 1 запись времени в другой месяц закрытого или поданного периода (первая: 01.10.2026 → 30.09.2026). K3c отказал бы. Правило предварительное: ждёт решения владельца."]]);
  const page = await s.call("periods.dry", { year: 2026, quarter: null, after: null, limit: 50 });
  assert.deepEqual([page.total, page.lines.map((row: any) => [row.action, row.path, row.preliminary ?? null])], [1, [["business.timezone", "Решение владельца", true]]]);
});

test("«Периоды»: строки «отказал бы» у своего периода — квартала по дню, года по периоду года; счётчик", async t => {
  const s = await settlementStand(t, [], "2026-10-05T10:00:00Z");
  await closeThird(s);
  await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "late", supplier: "SYNTHTOOLS SL", category: "other", date: "2026-09-10",
    minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual" });
  const view = await s.call("periods.view");
  const year = view.years.find((row: any) => row.year === 2026);
  assert.equal(view.dryCount, 2);
  assert.deepEqual(year.quarters.find((row: any) => row.quarter === 3).dry.map((row: any) => [row.action, row.day, row.path, row.preliminary ?? null]),
    [["expense.create", "2026-09-10", "Переоткрыть квартал", null]]);
  assert.deepEqual(year.dry.map((row: any) => [row.action, row.preliminary]), [["year.settings", true]]);
  assert.deepEqual(year.quarters.filter((row: any) => row.quarter !== 3).flatMap((row: any) => row.dry), []);
});
