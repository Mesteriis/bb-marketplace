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
