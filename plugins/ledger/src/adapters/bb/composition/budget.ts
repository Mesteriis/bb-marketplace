// The family budget wired to the accounts, wallets, «Личные финансы», the subscriptions and Spain's tax deadlines.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Actor } from "../../../core/registry/model.ts";
import { openCash } from "../accounts/cash.ts";
import type { AccountStore } from "../accounts/store.ts";
import { registerBudget } from "../budget/rpc.ts";
import { createBudget } from "../budget/service.ts";
import { openBudgetStore } from "../budget/store.ts";
import { openExchanges, registerExchanges } from "../personal/exchange.ts";
import { budgetTaxes, type BudgetTaxDeps } from "../budget/taxes.ts";
import type { ImportDatabase } from "../import.ts";
import type { Personal } from "../personal/service.ts";
import type { Subscriptions } from "../subscriptions/service.ts";
import { registerForecast } from "../forecast/rpc.ts";
import { createForecast } from "../forecast/service.ts";
import { expectedInvoices, payslipFigures } from "../forecast/sources.ts";
import { registerGoals } from "../goals/rpc.ts";
import { createGoals } from "../goals/service.ts";
import { openGoalStore } from "../goals/store.ts";
import type { openBillingStore } from "../billing/store.ts";

export function registerBudgetRpc(bb: BbPluginApi, deps: {
  db: ImportDatabase; today(): string; accounts: AccountStore; personal: Personal; subscriptions: Subscriptions;
  tax: BudgetTaxDeps["tax"]; vatLine?: BudgetTaxDeps["vatLine"]; vatQuarters?: BudgetTaxDeps["vatQuarters"]; targetExtras?: BudgetTaxDeps["targetExtras"]; annual?: BudgetTaxDeps["annual"];
  cashflow?: BudgetTaxDeps["cashflow"];
  /** Issued invoices for the forecast's expected receipts; without it Spain's receipts are the average. */
  billing?: Pick<ReturnType<typeof openBillingStore>, "version">;
}, resolveActor: () => Actor) {
  const cash = openCash({ db: deps.db, accounts: deps.accounts, personal: deps.personal });
  const taxes = budgetTaxes({ db: deps.db, today: deps.today, accounts: deps.accounts, personal: deps.personal, subscriptions: deps.subscriptions,
    compensations: () => [], tax: deps.tax, vatLine: deps.vatLine, vatQuarters: deps.vatQuarters, targetExtras: deps.targetExtras, annual: deps.annual,
    cashflow: deps.cashflow });
  const exchanges = openExchanges(deps.db, deps.personal);
  const budget = createBudget({ db: deps.db, store: openBudgetStore(deps.db), cash, today: deps.today, personal: deps.personal,
    subscriptions: deps.subscriptions, accounts: deps.accounts, taxes, exchanges });
  registerBudget(bb, { budget, cash, resolveActor });
  registerExchanges(bb, exchanges, resolveActor);
  const goals = createGoals({ db: deps.db, store: openGoalStore(deps.db), today: deps.today, accounts: deps.accounts,
    cushionBase: () => budget.cushionBase() });
  registerGoals(bb, goals, resolveActor);
  const billing = deps.billing;
  const forecast = createForecast({ today: deps.today, budget, goals, accounts: deps.accounts, taxes,
    invoices: () => billing ? expectedInvoices(deps.db, billing, deps.today()) : [], payslips: () => payslipFigures(deps.db) });
  registerForecast(bb, forecast, resolveActor);
  return { budget, cash, goals, forecast };
}
