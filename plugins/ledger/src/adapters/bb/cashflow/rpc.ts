// `cashflow.view`: read only, the owner's session with the archive right (`bb` comes scoped).
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { cashflowRpcSchemas } from "../../../core/cashflow/contract.ts";
import { cashflowView } from "../../../core/cashflow/view.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { cashflowInput, type CashflowSourceDeps } from "./source.ts";

export function registerCashflow(bb: BbPluginApi, deps: CashflowSourceDeps, resolveActor: () => Actor) {
  bb.rpc.register(defineRpcContract(cashflowRpcSchemas), {
    async "cashflow.view"() {
      resolveActor();
      const raw = await cashflowInput(deps);
      const input = deps.targetExtras ? { ...raw, ...await deps.targetExtras(raw) } : raw;
      return cashflowView(input.vat || !deps.vatLine ? input : { ...input, vatLine: deps.vatLine(input) });
    },
  });
}
