import type { AccountingContext } from "../reconciliation/accounting.ts";
import {
  defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi, type ExperimentalPluginRpcHandlerContext,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { Actor } from "../../../core/registry/model.ts";
import type { TaxFinancials } from "../../../core/tax-planning/calculation.ts";
import {
  acknowledge, byId, calendarEntry, calendarQuery, closeProfile, compare, comparisonResult, forecast, scopedMatchPayment,
  forecastList, forecastPage, scopedLinkAnnualPayment, notice, paymentMatch, profile, savedForecast, saveForecast, scenario, selection, taxpayer, TaxPlanningError,
} from "../../../core/tax-planning/model.ts";
import type { ImportDatabase } from "../import.ts";
import { createTaxArchiveStore } from "../tax-archive/store.ts";
import { createTaxPaymentComparison, type TaxBank } from "./payments.ts";
import { createTaxPlanningStore } from "./store.ts";

export const taxPlanningRpcContract = defineRpcContract({
  "taxPlanning.saveProfile": { input: profile, output: profile },
  "taxPlanning.closeProfile": { input: closeProfile, output: profile },
  "taxPlanning.profiles": { input: taxpayer, output: z.array(profile) },
  "taxPlanning.saveScenario": { input: scenario, output: scenario },
  "taxPlanning.scenarios": { input: taxpayer, output: z.array(scenario) },
  "taxPlanning.forecasts": { input: forecastPage, output: forecastList },
  "taxPlanning.preview": { input: selection, output: forecast },
  "taxPlanning.saveForecast": { input: saveForecast, output: savedForecast },
  "taxPlanning.getForecast": { input: byId, output: savedForecast.nullable() },
  "taxPlanning.calendar": { input: calendarQuery, output: z.array(calendarEntry) },
  "taxPlanning.notifications": { input: taxpayer, output: z.array(notice) },
  "taxPlanning.acknowledge": { input: acknowledge, output: z.boolean() },
  "taxPlanning.matchPayment": { input: scopedMatchPayment, output: paymentMatch },
  "taxPlanning.linkAnnualPayment": { input: scopedLinkAnnualPayment, output: z.boolean() },
  "taxPlanning.compare": { input: compare, output: comparisonResult },
});

export function registerTaxPlanningRoutes(bb: BbPluginApi, options: {
  resolveActor(context: ExperimentalPluginRpcHandlerContext): Actor | null;
  financials: TaxFinancials;
  bank: TaxBank;
  accounting?: AccountingContext;
  today(): string;
}): void {
  const storage = bb.storage.database();
  const db: ImportDatabase = {
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  const store = createTaxPlanningStore(db, options.financials, options.today);
  const payments = createTaxPaymentComparison(db, createTaxArchiveStore(db), options.bank, options.accounting);

  async function run<T>(context: ExperimentalPluginRpcHandlerContext, handler: (actor: Actor | null) => T): Promise<Awaited<T>> {
    try {
      return await handler(options.resolveActor(context));
    } catch (error) {
      if (error instanceof TaxPlanningError) {
        throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      }
      if (error instanceof z.ZodError) {
        throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Данные не прошли проверку." });
      }
      throw error;
    }
  }

  function requireForecast(actor: Actor | null, id: string) {
    const record = store.getForecast(actor, id);
    if (!record) throw new TaxPlanningError("not_found", "Версия прогноза не найдена.");
    return record;
  }

  bb.rpc.register(taxPlanningRpcContract, {
    "taxPlanning.saveProfile": (input, context) => run(context, actor => store.saveProfile(actor, input)),
    "taxPlanning.closeProfile": (input, context) => run(context, actor => store.closeProfile(actor, input)),
    "taxPlanning.profiles": ({ taxpayerId }, context) => run(context, actor => store.profiles(actor, taxpayerId)),
    "taxPlanning.saveScenario": (input, context) => run(context, actor => store.saveScenario(actor, input)),
    "taxPlanning.scenarios": ({ taxpayerId }, context) => run(context, actor => store.scenarios(actor, taxpayerId)),
    "taxPlanning.forecasts": (input, context) => run(context, actor => store.forecasts(actor, input)),
    "taxPlanning.preview": (input, context) => run(context, actor => store.preview(actor, input)),
    "taxPlanning.saveForecast": (input, context) => run(context, actor => store.saveForecast(actor, input)),
    "taxPlanning.getForecast": ({ id }, context) => run(context, actor => store.getForecast(actor, id)),
    "taxPlanning.calendar": ({ taxpayerId, from, through }, context) => run(context, actor => store.calendar(actor, taxpayerId, from, through)),
    "taxPlanning.notifications": ({ taxpayerId }, context) => run(context, actor => store.notifications(actor, taxpayerId)),
    "taxPlanning.acknowledge": ({ taxpayerId, id }, context) => run(context, actor => store.acknowledge(actor, taxpayerId, id)),
    "taxPlanning.matchPayment": (input, context) => run(context, actor => payments.matchPayment(actor, input)),
    "taxPlanning.linkAnnualPayment": (input, context) =>
      run(context, actor => payments.linkAnnualPayment(actor, requireForecast(actor, input.id), input)),
    "taxPlanning.compare": ({ id, model, clientId }, context) =>
      run(context, actor => payments.compare(actor, requireForecast(actor, id), model, clientId)),
  }, { experimental_discoverable: false });
}
