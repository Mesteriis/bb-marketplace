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

export function registerBudgetRpc(bb: BbPluginApi, deps: {
  db: ImportDatabase; today(): string; accounts: AccountStore; personal: Personal; subscriptions: Subscriptions;
  tax: BudgetTaxDeps["tax"]; vatLine?: BudgetTaxDeps["vatLine"]; targetExtras?: BudgetTaxDeps["targetExtras"]; annual?: BudgetTaxDeps["annual"];
  cashflow?: BudgetTaxDeps["cashflow"];
}, resolveActor: () => Actor) {
  const cash = openCash({ db: deps.db, accounts: deps.accounts, personal: deps.personal });
  const taxes = budgetTaxes({ db: deps.db, today: deps.today, accounts: deps.accounts, personal: deps.personal, subscriptions: deps.subscriptions,
    compensations: () => [], tax: deps.tax, vatLine: deps.vatLine, targetExtras: deps.targetExtras, annual: deps.annual,
    cashflow: deps.cashflow });
  const exchanges = openExchanges(deps.db, deps.personal);
  const budget = createBudget({ db: deps.db, store: openBudgetStore(deps.db), cash, today: deps.today, personal: deps.personal,
    subscriptions: deps.subscriptions, accounts: deps.accounts, taxes, exchanges });
  registerBudget(bb, { budget, cash, resolveActor });
  registerExchanges(bb, exchanges, resolveActor);
  return { budget, cash };
}
