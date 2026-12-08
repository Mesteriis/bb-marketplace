// The owner's «Периоды» RPC (K3a); `bb` is already scoped to the archive right. Reading only.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { periodsRpcSchemas } from "../../../core/periods/contract.ts";
import type { PeriodsService } from "./service.ts";

export function registerPeriods(bb: BbPluginApi, periods: PeriodsService, resolveActor: () => unknown) {
  bb.rpc.register(defineRpcContract(periodsRpcSchemas), {
    "periods.view": async () => { resolveActor(); return periods.view(); },
    "periods.check": async () => { resolveActor(); return periods.check(); },
  });
}
