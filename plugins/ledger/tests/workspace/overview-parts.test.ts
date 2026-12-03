import assert from "node:assert/strict";
import { test } from "node:test";
import { overviewOf, type OverviewDeps } from "../../src/adapters/bb/composition/workspace-overview.ts";

// A database that returns nothing: the parts under test come from the dependencies.
const db = { prepare: () => ({ all: () => [], get: () => undefined }) } as unknown as OverviewDeps["db"];
const binding = { clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: "bank-a" } as const;
const deps = (override: Partial<OverviewDeps>): OverviewDeps => ({
  db, timeZone: "Europe/Moscow", permitted: () => true, settlement: () => binding as never,
  received: () => new Map([["2026-11", 640000n]]), unmatched: () => [], monthChecks: () => [],
  unsettledMeetings: () => ({ blocking: 2, unassigned: 0 }), ...override,
});
const input = { clientId: "client", contractId: "deal", month: "2026-11" };

test("сбой одной части обзора не гасит остальные: часть пустая, причина названа", () => {
  const bank = overviewOf(deps({ unmatched: () => { throw new Error("synthetic"); } }), input);
  assert.deepEqual(bank.problems, [{ part: "bank", message: "Не удалось прочитать операции к сверке." }]);
  assert.deepEqual([bank.bank, bank.months.at(-1)?.receivedMinor, bank.meetings], [[], "640000", 2]);

  const money = overviewOf(deps({ received: () => { throw new Error("synthetic"); } }), input);
  assert.deepEqual(money.problems, [{ part: "money", message: "Не удалось прочитать поступления и расходы." }]);
  assert.equal(money.meetings, 2);

  const meetings = overviewOf(deps({ unsettledMeetings: () => { throw new Error("synthetic"); } }), input);
  assert.deepEqual([meetings.problems, meetings.meetings], [[{ part: "meetings", message: "Не удалось прочитать встречи месяца." }], null]);
  assert.deepEqual(overviewOf(deps({}), input).problems, []);
});

test("открытые проверки месяца, кроме времени и встреч, и обзор без права архива", () => {
  const checks = () => [
    { id: "time" as const, title: "Отправить время", detail: "", completed: false },
    { id: "meetings" as const, title: "Учесть встречу", detail: "", completed: false },
    { id: "expenses" as const, title: "Проверить чек", detail: "", completed: false },
    { id: "bank" as const, title: "Объяснить банковское расхождение", detail: "", completed: true },
  ];
  assert.deepEqual(overviewOf(deps({ monthChecks: checks }), input).checks, [{ id: "expenses", title: "Проверить чек" }]);
  // Without the archive right the money and the bank say so; meetings and checks still show.
  const limited = overviewOf(deps({ monthChecks: checks, permitted: scope => scope !== "archive" }), input);
  assert.deepEqual(limited.problems, [
    { part: "money", message: "Поступления и расходы видны с доступом к архиву Ledger." },
    { part: "bank", message: "Операции к сверке видны с доступом к архиву Ledger." },
  ]);
  assert.deepEqual([limited.meetings, limited.checks], [2, [{ id: "expenses", title: "Проверить чек" }]]);
});

test("обзор: «К компенсации» клиента договора, без права расходов — нет строки", () => {
  const due = () => ({ client: "Клиент К", due: [{ currency: "EUR", minor: "120000" }] });
  assert.deepEqual(overviewOf(deps({ compensationDue: due }), input).compensation,
    { client: "Клиент К", due: [{ currency: "EUR", minor: "120000" }] });
  assert.equal(overviewOf(deps({ compensationDue: due, permitted: scope => scope !== "expenses" }), input).compensation, null);
});
