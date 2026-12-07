// Review 1 of the quick actions: «today» is the plugin's day in Madrid, not UTC (point 1); push and «Обзор» follow only
// the latest package of each contract and action and only of a contract still in the registry (point 3); the same form on
// another day is counted anew (point 5). Training contract `servicesText`: 90 days' notice, the kind of days not said.
import assert from "node:assert/strict";
import { test } from "node:test";
import { honestPackage } from "./fixtures.ts";
import { assessed } from "./profile.ts";

const terminate = (date: string) => ({ kind: "terminate", date, ground: "without_cause", comment: "" }) as const;
const day = 86_400_000;

test("сегодня — день Мадрида: 30.12 23:30Z — это 31.12; расторжение 30.03.2027 за 90 дней — срок пропущен", { timeout: 120_000 }, async t => {
  const profile = await assessed(t, "2026-12-30T23:30:00Z");
  const preview = await profile.call("contractActions.preview", { contractId: "c1", assessmentId: profile.assessmentId, form: terminate("2027-03-30") });
  assert.deepEqual(preview.deadlines, { lastSendDay: "2026-12-30", earliestDate: "2027-03-31", compliant: false, notes: [
    "Вид дней в договоре не указан: срок посчитан в календарных днях.",
    "Срок не соблюдается: уведомить нужно было не позже 30.12.2026; ближайшая допустимая дата — 31.03.2027."] });
  // «Обзор» and push by Madrid's day: the last day 07.01.2027 is 7 days ahead of 31.12 (8 of 30.12 by UTC).
  await profile.packaged(terminate("2027-04-07"));
  // The hidden threads' titles carry Madrid's day too (review 2).
  assert.deepEqual(profile.spawned.slice(2).map(row => row.args.title),
    ["Ledger · комплект по договору · составитель · 31.12.2026", "Ledger · комплект по договору · проверяющий · 31.12.2026"]);
  assert.deepEqual((await profile.call("contractActions.pending")).items.map((row: any) => [row.lastSendDay, row.daysLeft]), [["2027-01-07", 7]]);
  await profile.harness.behavior.runSchedule("contract-review");
  assert.deepEqual(profile.pushes.map(row => row.title), ["Ledger: последний день отправки уведомления через 7 дн."]);
});

test("push и «Обзор» — только по последнему комплекту договора и действия: комплект на 20.03, затем на 31.03 — один push по 31.03", { timeout: 120_000 }, async t => {
  const profile = await assessed(t);
  await profile.packaged(terminate("2027-03-20"));
  await profile.packaged(terminate("2027-03-31"));
  assert.deepEqual((await profile.call("contractActions.pending")).items.map((row: any) => row.lastSendDay), ["2026-12-31"]);
  // 14.12: the replaced package's last day (20.12) is 6 days ahead — no push for it.
  t.mock.timers.tick(8 * day);
  await profile.harness.behavior.runSchedule("contract-review");
  assert.deepEqual(profile.pushes, []);
  // 24.12: the latest one's (31.12) — one push.
  t.mock.timers.tick(10 * day);
  await profile.harness.behavior.runSchedule("contract-review");
  await profile.harness.behavior.runSchedule("contract-review");
  assert.deepEqual(profile.pushes.map((row: { body: string }) => row.body), ["Д-c1 · Расторгнуть договор: отправить не позже 31.12.2026. Ledger ничего не отправляет сам."]);
});

test("договора нет в реестре — ни push, ни строки «Обзора»", { timeout: 120_000 }, async t => {
  const profile = await assessed(t);
  await profile.packaged(terminate("2027-03-10"));
  profile.db.exec("DELETE FROM ledger_registry_records WHERE kind='contract' AND id='c1'");
  await profile.harness.behavior.runSchedule("contract-review");
  assert.deepEqual(profile.pushes, []);
  await profile.relogin();
  assert.deepEqual((await profile.call("contractActions.pending")).items, []);
});

test("те же данные на следующий день — новый расчёт сроков, не прежний запуск", { timeout: 120_000 }, async t => {
  const profile = await assessed(t);
  const form = terminate("2027-03-31");
  // A package done (not an expired request): the same day returns it.
  const first = await profile.call("contractActions.start", { contractId: "c1", assessmentId: profile.assessmentId, form: terminate("2027-03-31") })
    .then(async run => { await profile.actionThread(3);
      await profile.tool("ledger_contract_package", honestPackage(profile.actionRequest(2)), profile.spawned[2].id);
      await profile.actionThread(4);
      await profile.tool("ledger_contract_package_review", { requestId: profile.actionRequest(3), verdicts: [] }, profile.spawned[3].id);
      return run; });
  const same = await profile.call("contractActions.start", { contractId: "c1", assessmentId: profile.assessmentId, form });
  assert.deepEqual([same.created, same.run.id, same.run.state], [false, first.run.id, "reviewed"]);
  t.mock.timers.tick(day);
  await profile.relogin();
  const next = await profile.call("contractActions.start", { contractId: "c1", assessmentId: profile.assessmentId, form });
  assert.equal(next.created, true);
  assert.deepEqual([first.run.deadlines.earliestDate, next.run.deadlines.earliestDate], ["2027-03-06", "2027-03-07"]);
});
