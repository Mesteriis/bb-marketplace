import type { RateLookup } from "../../../core/billing/contracts.ts";
import type { Expense } from "../../../core/expenses/contracts.ts";

export function expenseMatchesContract(
  rateOn: RateLookup, contractId: string, { projectId, date }: Pick<Expense, "projectId" | "date">,
): boolean {
  return rateOn({ contractId, projectId, on: date }) !== null;
}
