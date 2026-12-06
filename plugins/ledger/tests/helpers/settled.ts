// Test helper: a cashflow input with the one distribution of tax payments, counted by the same core function
// `cashflowState` uses (`distributeTaxes`) — model 130 only, as these inputs carry no 303 or 100 obligations.
import { distributeTaxes } from "../../src/core/cashflow/tax.ts";
import { cashflowView, type CashflowInput } from "../../src/core/cashflow/view.ts";

export function settled(input: CashflowInput): CashflowInput {
  return { ...input, taxSettlement: distributeTaxes({ today: input.today, operations: input.operations,
    subscriptions: new Map(input.subscriptions.map(row => [row.id, row])), archivePayments: input.archivePayments,
    archiveDeclarations: input.archiveDeclarations, regime: input.regime, deductions: input.deductions, advanceRates: input.advanceRates }) };
}
/** «Обзор» as `cashflowState` gives it: with the distribution. */
export const settledView = (input: CashflowInput) => cashflowView(settled(input));
