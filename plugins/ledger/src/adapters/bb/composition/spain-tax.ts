// «Налоги Испании» wired to the operations, subscriptions, expenses, invoices and the AEAT archive.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Actor } from "../../../core/registry/model.ts";
import type { CashflowSourceDeps } from "../cashflow/source.ts";
import { registryTransaction } from "../registry/migration.ts";
import { ecbHistoryRefresher, ecbHistorySchedule, ecbHistoryView, historyCurrencies } from "../spain-tax/ecb-history.ts";
import { readEcbAnswer } from "../spain-tax/ecb-rates.ts";
import { registerSpainTax } from "../spain-tax/rpc.ts";
import { createSpainTax, type SpainTaxDeps } from "../spain-tax/service.ts";
import { openSpainTaxStore } from "../spain-tax/store.ts";
import { fillWaitingRates } from "../spain-tax/auto-rate.ts";

export function openSpainTaxRpc(bb: BbPluginApi, deps: Omit<CashflowSourceDeps, "compensations"> & Pick<SpainTaxDeps, "expenses" | "billing">
  & { schedule(name: string, cron: string, run: () => Promise<void>): void },
  resolveActor: () => Actor) {
  const spainTax = createSpainTax({ db: deps.db, store: openSpainTaxStore(deps.db), today: deps.today,
    cashflow: { ...deps, compensations: () => [] }, expenses: deps.expenses, billing: deps.billing });
  // Rates history slice: the ECB's official history of the data's currencies. The global fetch is read at call time: tests
  // replace it.
  const refresher = ecbHistoryRefresher({ db: deps.db, currencies: () => historyCurrencies(deps.db), read: url => readEcbAnswer(() => fetch, { url }),
    today: deps.today, now: () => new Date(), pause: ms => new Promise(resolve => setTimeout(resolve, ms).unref?.()), newId: () => crypto.randomUUID(),
    transaction: run => registryTransaction(deps.db, run) });
  // Small slice 15: after a load (scheduled, by the button, at the start), the invoices marked «ждёт официального курса»
  // take theirs — those only, each when the history covers its currency and day, whatever another currency's failure (review
  // of small slice 15, A): a currency the load failed for is not covered further, its invoices wait.
  const load = async (trigger: "auto" | "button") => {
    const run = await refresher.run(trigger);
    if (run) registryTransaction(deps.db, () => fillWaitingRates(deps.db, deps.today()));
    return run;
  };
  registerSpainTax(bb, spainTax, resolveActor, { status: () => ecbHistoryView(deps.db, historyCurrencies(deps.db), deps.today()),
    refresh: () => load("button") });
  // Hourly; a day already loaded asks nothing — one load a day.
  deps.schedule("ecb-rates", ecbHistorySchedule, async () => {
    const run = await load("auto");
    if (run?.error) throw new Error(`Курсы ЕЦБ: ${run.error}`);
  });
  // The start never waits for the history nor fails for it.
  void load("auto").catch(() => undefined);
  return spainTax;
}
