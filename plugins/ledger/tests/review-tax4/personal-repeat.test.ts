// Review 4 of the second queue, finding 7: «Создать и связать» in «Личное» repeated after a lost answer, when the expense was
// moved to a project meanwhile, links the operation there — never «Трата не найдена» from the general ledger.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAndLink } from "../../src/adapters/bb/app-shell/personal-expense.ts";
import { LedgerClientError } from "../../src/adapters/bb/client/errors.ts";

const operation = { account: "acc", id: "op-1", date: "2026-11-03", minor: "-4500", currency: "EUR" } as never;
const expense = { projectId: "_general", id: "bank-0123456789abcdef01234567", supplier: "Synthshop", category: "other", date: "2026-11-03",
  minor: "4500", currency: "EUR", basis: "Чек" } as never;
const row = (projectId: string) => ({ expense: { ...(expense as object), projectId }, originals: [], spent: null, compensation: { state: "none" }, locked: false,
  compensationNote: null, compensationWarning: null });

function fake(where: string | null) {
  const calls: [string, any][] = [];
  const call = (async (method: string, input: any) => {
    calls.push([method, input]);
    if (method === "expenses.create") throw new LedgerClientError("conflict", undefined, "Расход уже есть в другом проекте.");
    if (method === "expenses.compensationLedger") return { rows: where ? [row(where)] : [], totals: [] };
    return row(input.projectId);
  }) as never;
  return { call, calls };
}

test("повтор после переноса в проект pr: связь ставится в pr", async () => {
  const { call, calls } = fake("pr");
  await createAndLink(call, operation, expense);
  assert.deepEqual(calls.at(-1), ["expenses.linkSpent", { projectId: "pr", expenseId: "bank-0123456789abcdef01234567", spent: { account: "acc", operationId: "op-1" } }]);
});

test("повтор, расход в общих: связь в общих, как раньше", async () => {
  const { call, calls } = fake("_general");
  await createAndLink(call, operation, expense);
  assert.equal(calls.at(-1)![1].projectId, "_general");
});

test("повтор, расхода нигде нет: понятный отказ, связь не ставится", async () => {
  const { call, calls } = fake(null);
  await assert.rejects(createAndLink(call, operation, expense), { message: "Расход bank-0123456789abcdef01234567 этой операции не найден: обновите список расходов и повторите." });
  assert.equal(calls.some(([method]) => method === "expenses.linkSpent"), false);
});
