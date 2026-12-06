// «Создать и связать» on a bank operation of «Личное»: the expense's id follows from the operation, so a repeat after a lost
// answer finds the first one. That expense may since have been moved to a project (review 4 of the second queue, finding
// 7): the repeat links the operation where the expense is now, never to a missing one in the general ledger.
import { generalExpenseProject, type Expense } from "../../../core/expenses/contracts.ts";
import { expenseMarkSchemas } from "../../../core/expenses/marks-contract.ts";
import type { PersonalOperation } from "../../../core/personal/contract.ts";
import { LedgerClientError } from "../client/errors.ts";
import type { LedgerScreenProps } from "./index.ts";

export const lostExpenseMessage = (id: string) => `Расход ${id} этой операции не найден: обновите список расходов и повторите.`;

/** Creates the operation's expense in the general ledger (or finds it after a repeat) and links the operation to it. */
export async function createAndLink(call: LedgerScreenProps["call"], operation: PersonalOperation, expense: Expense) {
  let projectId = generalExpenseProject;
  try {
    await call("expenses.create", { expense, clientId: null });
  } catch (error) {
    if (!(error instanceof LedgerClientError && error.code === "conflict")) throw error;
    // A repeat: the expense exists — in the general ledger, or in the project it was moved to.
    const ledger = expenseMarkSchemas["expenses.compensationLedger"].output.parse(
      await call("expenses.compensationLedger", { year: Number(operation.date.slice(0, 4)) }));
    const own = ledger.rows.find(row => row.expense.id === expense.id);
    if (!own) throw new Error(lostExpenseMessage(expense.id));
    projectId = own.expense.projectId;
  }
  return call("expenses.linkSpent", { projectId, expenseId: expense.id, spent: { account: operation.account, operationId: operation.id } });
}
