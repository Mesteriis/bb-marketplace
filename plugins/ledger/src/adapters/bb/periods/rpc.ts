// The owner's «Периоды» RPC (K3a, K3b); `bb` is already scoped to the archive right. The state and the guard read only; the
// quarter's closing without filing and its reopening go through a preview and its token.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { periodsRpcSchemas } from "../../../core/periods/contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { PeriodsError, type PeriodsService } from "./service.ts";

export function registerPeriods(bb: BbPluginApi, periods: PeriodsService, resolveActor: () => Actor) {
  async function run<T>(action: (actor: Actor) => T | Promise<T>) {
    const actor = resolveActor();
    try {
      return await action(actor);
    } catch (error) {
      if (error instanceof PeriodsError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(periodsRpcSchemas), {
    "periods.view": () => run(() => periods.view()),
    "periods.check": () => run(() => periods.check()),
    "periods.dry": ({ year, quarter, after, limit }) => run(() => periods.dry(year, quarter, after, limit)),
    "periods.previewCloseQuarter": ({ year, quarter }) => run(() => periods.previewCloseQuarter(year, quarter)),
    "periods.closeQuarter": ({ year, quarter, confirmation }) => run(actor => periods.closeQuarter(actor, year, quarter, confirmation)),
    "periods.previewReopenQuarter": ({ year, quarter }) => run(() => periods.previewReopenQuarter(year, quarter)),
    "periods.previewReleaseYear": ({ year }) => run(actor => periods.previewReleaseYear(actor, year)),
    "periods.releaseYear": ({ year, confirmation }) => run(actor => periods.releaseYear(actor, year, confirmation)),
    "periods.reopenQuarter": ({ year, quarter, reason, confirmation }) => run(actor => periods.reopenQuarter(actor, year, quarter, reason, confirmation)),
  });
}
