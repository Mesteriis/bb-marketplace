// «Кешфлоу» wired to the accounts, «Личные финансы», the subscriptions, the compensations and the AEAT archive.
import type { MoneyAccounts } from "../accounts/current.ts";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Actor } from "../../../core/registry/model.ts";
import { cashflowState, registerCashflow } from "../cashflow/rpc.ts";
import type { CashflowSourceDeps } from "../cashflow/source.ts";
import { openTaxLinks } from "../taxes/links.ts";
import type { ImportDatabase } from "../import.ts";
import type { Personal } from "../personal/service.ts";
import { retentionNotes } from "../settlements/unaccounted.ts";
import type { Subscriptions } from "../subscriptions/service.ts";

export function registerCashflowRpc(bb: BbPluginApi, deps: {
  db: ImportDatabase; today(): string; accounts: MoneyAccounts; personal: Personal; subscriptions: Subscriptions;
  tax: CashflowSourceDeps["tax"];
  /** The IVA line of «Налоги» from «Налоги Испании» when no confirmed snapshot covers the quarter. */
  vatLine?: CashflowSourceDeps["vatLine"];
  /** The IRPF deductions model and advance rates of «IRPF» for the tax target. */
  targetExtras?: CashflowSourceDeps["targetExtras"];
  /** 303 of the open quarters and model 100 of the years in view: obligations of the one distribution of tax payments. */
  vatQuarters?: CashflowSourceDeps["vatQuarters"]; annual?: CashflowSourceDeps["annual"]; annualPayment?: CashflowSourceDeps["annualPayment"];
  /** The key of the asking session's rights `due` is answered by: a count is kept apart for each. */
  rights?: CashflowSourceDeps["rights"];
  /** What a client still has to reimburse; `null` without the expenses right. */
  due: ((clientId: string) => { client: string; due: { currency: string; minor: string }[] }) | null;
}, resolveActor: () => Actor) {
  const { db, due } = deps;
  const links = openTaxLinks(db);
  const compensations = () => {
    if (!due || !db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_registry_records'").get()) return [];
    return db.prepare("SELECT id FROM ledger_registry_records WHERE kind='client' ORDER BY id").all().flatMap(row => {
      const clientId = String(row.id);
      const { client, due: rows } = due(clientId);
      return rows.map(item => ({ clientId, client, currency: item.currency, minor: item.minor }));
    });
  };
  const state = cashflowState({ db, today: deps.today, accounts: deps.accounts, personal: deps.personal, subscriptions: deps.subscriptions,
    compensations, tax: deps.tax, vatLine: deps.vatLine, targetExtras: deps.targetExtras, vatQuarters: deps.vatQuarters, annual: deps.annual,
    annualPayment: deps.annualPayment, taxLinks: () => links.all(), rights: deps.rights });
  registerCashflow(bb, state, resolveActor, year => retentionNotes(db, year));
  return state;
}
