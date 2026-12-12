// The family budget wired to the accounts, wallets, «Личные финансы», the subscriptions and Spain's tax deadlines.
import type { MoneyAccounts } from "../accounts/current.ts";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Actor } from "../../../core/registry/model.ts";
import { openCash } from "../accounts/cash.ts";
import { registerBudget } from "../budget/rpc.ts";
import { createBudget } from "../budget/service.ts";
import { openBudgetStore } from "../budget/store.ts";
import { openExchanges, registerExchanges } from "../personal/exchange.ts";
import { openExchangeDeals, registerExchangeDeals } from "../personal/exchange-deals.ts";
import { personalJournalTable } from "../personal/schema.ts";
import { budgetTaxes, type BudgetTaxDeps } from "../budget/taxes.ts";
import { cashflowState } from "../cashflow/rpc.ts";
import { dataVersion } from "../data-version.ts";
import { openTaxLinks } from "../taxes/links.ts";
import type { TaxLinkInput } from "../../../core/budget/contract.ts";
import type { ImportDatabase } from "../import.ts";
import type { Personal } from "../personal/service.ts";
import type { Subscriptions } from "../subscriptions/service.ts";
import { registerForecast } from "../forecast/rpc.ts";
import { createForecast } from "../forecast/service.ts";
import { expectedInvoices, foreignExpectedInvoices } from "../forecast/sources.ts";
import type { PayslipFigure } from "../../../core/forecast/build.ts";
import { settlementWarning } from "../settlements/pending.ts";
import { registerGoals } from "../goals/rpc.ts";
import { createGoals } from "../goals/service.ts";
import { openGoalStore } from "../goals/store.ts";

export function registerBudgetRpc(bb: BbPluginApi, deps: {
  db: ImportDatabase; today(): string; accounts: MoneyAccounts; personal: Personal; subscriptions: Subscriptions;
  tax: BudgetTaxDeps["tax"]; vatLine?: BudgetTaxDeps["vatLine"]; vatQuarters?: BudgetTaxDeps["vatQuarters"]; targetExtras?: BudgetTaxDeps["targetExtras"]; annual?: BudgetTaxDeps["annual"];
  cashflow?: BudgetTaxDeps["cashflow"];
  /** The key of the asking session's rights the shared cashflow is counted by (`CashflowSourceDeps.rights`). */
  rights?: BudgetTaxDeps["rights"];
  /** «К выплате» of the payslips by month, parsed as a read parses: never the cache straight (it is not in backups). */
  payslips(): Promise<PayslipFigure[]>;
  /** Both sides of the transfers suggested now: no credit of an exchange deal (small slice 18). */
  transferSides?(): ReadonlySet<string>;
  /** Small slice 16.2: both sides of every confirmed transfer — no exchange deal takes them. */
  confirmedSides?(): ReadonlySet<string>;
}, resolveActor: () => Actor) {
  const cash = openCash({ db: deps.db, accounts: deps.accounts, personal: deps.personal });
  const taxDeps = { db: deps.db, today: deps.today, accounts: deps.accounts, personal: deps.personal, subscriptions: deps.subscriptions,
    compensations: () => [], tax: deps.tax, vatLine: deps.vatLine, vatQuarters: deps.vatQuarters, targetExtras: deps.targetExtras, annual: deps.annual,
    taxLinks: () => openTaxLinks(deps.db).all(), rights: deps.rights };
  const taxes = budgetTaxes({ ...taxDeps, cashflow: deps.cashflow });
  const exchanges = openExchanges(deps.db, deps.personal);
  const exchangeDeals = openExchangeDeals(deps.db, { personal: deps.personal, accounts: deps.accounts, transferSides: deps.transferSides, confirmedSides: deps.confirmedSides,
    journal: (actor, action, detail) => deps.db.prepare(`INSERT INTO ${personalJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`)
      .run(actor, new Date().toISOString(), action, JSON.stringify(detail)) });
  const budget = createBudget({ db: deps.db, store: openBudgetStore(deps.db), cash, today: deps.today, personal: deps.personal,
    subscriptions: deps.subscriptions, accounts: deps.accounts, taxes, exchanges });
  // The owner's word on a tax that «требует сверки»: checked against the distribution «Обзор» and the budget read now.
  const links = openTaxLinks(deps.db);
  const counted = deps.cashflow ?? cashflowState(taxDeps);
  const known = async () => {
    const { taxes: own } = await counted();
    return { obligations: new Set(own.settlement.obligations.map(row => row.key)),
      debits: new Set(own.settlement.debits.map(row => `${row.account}\u0000${row.id}`)),
      // The bank lines that are an archive payment's own (linked, or its sum within 10 days with no rival): not the owner's to give.
      twins: new Map(own.settlement.debits.filter(row => row.twin).map(row => [`${row.account}\u0000${row.id}`, row.obligation])) };
  };
  const taxWord = {
    async link(actor: Actor, input: TaxLinkInput) { return links.save(actor.id, input, await known()); },
    async unlink(actor: Actor, obligation: string) { return links.remove(actor.id, obligation); },
  };
  registerBudget(bb, { budget, cash, taxWord, resolveActor });
  registerExchanges(bb, exchanges, resolveActor);
  registerExchangeDeals(bb, exchangeDeals, resolveActor);
  const goals = createGoals({ db: deps.db, store: openGoalStore(deps.db), today: deps.today, accounts: deps.accounts,
    cushionBase: () => budget.cushionBase() });
  registerGoals(bb, goals, resolveActor);
  const forecast = createForecast({ today: deps.today, version: () => `${dataVersion(deps.db)}:${deps.rights?.() ?? ""}`, budget, goals, accounts: deps.accounts, taxes,
    invoices: () => [...expectedInvoices(deps.db, deps.today()), ...foreignExpectedInvoices(deps.db, deps.today())]
      .sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label)), payslips: deps.payslips,
    settlementWarning: () => settlementWarning(deps.db), exchangeExpected: () => exchangeDeals.expected(),
    exchangeClosedLater: () => exchangeDeals.closedLater() });
  registerForecast(bb, forecast, resolveActor);
  return { budget, cash, goals, forecast, exchangeDeals };
}
