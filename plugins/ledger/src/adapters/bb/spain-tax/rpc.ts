// The owner's «Налоги Испании» RPC; `bb` is already scoped to the archive right.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { Actor } from "../../../core/registry/model.ts";
import { spainTaxRpcSchemas, type EcbRatesView } from "../../../core/spain-tax/contract.ts";
import { SpainTaxError, type SpainTax } from "./service.ts";

export function registerSpainTax(bb: BbPluginApi, spainTax: SpainTax, resolveActor: () => Actor,
  ecbRates: { status(): EcbRatesView; refresh(): Promise<unknown> }) {
  async function run<T>(action: (actor: Actor) => T | Promise<T>) {
    const actor = resolveActor();
    try {
      return await action(actor);
    } catch (error) {
      if (error instanceof SpainTaxError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      if (error instanceof z.ZodError) {
        throw new experimental_PluginRpcRefusal({ code: "invalid", message: error.issues.map(issue => issue.message).join(" ") });
      }
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(spainTaxRpcSchemas), {
    "spainTax.quarter": ({ year, quarter }) => run(() => spainTax.quarter(year, quarter)),
    "spainTax.suppliers": ({ year }) => run(async () => ({ year, rows: await spainTax.suppliers(year) })),
    "spainTax.classify": input => run(actor => spainTax.classify(actor, input)),
    "spainTax.invoices": ({ year }) => run(async () => ({ year, rows: await spainTax.invoices(year) })),
    "spainTax.classifyInvoice": input => run(actor => spainTax.classifyInvoice(actor, input)),
    "spainTax.setSaleRate": input => run(actor => spainTax.setSaleRate(actor, input)),
    "spainTax.saleRates": () => run(() => spainTax.saleRates()),
    "spainTax.setClientTerritory": input => run(actor => spainTax.setClientTerritory(actor, input)),
    "spainTax.clientTerritory": ({ clientId }) => run(() => spainTax.clientTerritory(clientId)),
    "spainTax.autoRateNotes": () => run(() => spainTax.autoRateNotes()),
    "spainTax.proposeSaleRate": ({ invoiceId }) => run(() => spainTax.proposeSaleRate(invoiceId)),
    "spainTax.ecbRates": () => run(() => ecbRates.status()),
    "spainTax.refreshEcbRates": () => run(async () => {
      await ecbRates.refresh();
      return ecbRates.status();
    }),
    // The result of a filed form: the figures only — the quarter's composition is its recorded filing (review 3 of the K1 audit).
    "spainTax.recordFiled": input => run(actor => spainTax.recordFiled(actor, input)),
    "spainTax.reconcile": ({ year }) => run(() => spainTax.reconcile(year)),
    "spainTax.previewFiling": input => run(() => spainTax.previewFiling(input)),
    "spainTax.recordFiling": input => run(actor => spainTax.recordFiling(actor, input)),
    "spainTax.previewAmendment": input => run(() => spainTax.previewAmendment(input)),
    "spainTax.recordAmendment": input => run(actor => spainTax.recordAmendment(actor, input)),
    "spainTax.previewAmendmentFix": input => run(() => spainTax.previewAmendmentFix(input)),
    "spainTax.fixAmendment": input => run(actor => spainTax.fixAmendment(actor, input)),
  });
}
