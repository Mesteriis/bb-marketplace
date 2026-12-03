// «Налоги Испании» wired to the operations, subscriptions, expenses, invoices and the AEAT archive.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Actor } from "../../../core/registry/model.ts";
import type { CashflowSourceDeps } from "../cashflow/source.ts";
import { registerSpainTax } from "../spain-tax/rpc.ts";
import { createSpainTax, type SpainTaxDeps } from "../spain-tax/service.ts";
import { openSpainTaxStore } from "../spain-tax/store.ts";

export function openSpainTaxRpc(bb: BbPluginApi, deps: Omit<CashflowSourceDeps, "compensations"> & Pick<SpainTaxDeps, "expenses" | "billing">,
  resolveActor: () => Actor) {
  const spainTax = createSpainTax({ db: deps.db, store: openSpainTaxStore(deps.db), today: deps.today,
    cashflow: { ...deps, compensations: () => [] }, expenses: deps.expenses, billing: deps.billing });
  registerSpainTax(bb, spainTax, resolveActor);
  return spainTax;
}
