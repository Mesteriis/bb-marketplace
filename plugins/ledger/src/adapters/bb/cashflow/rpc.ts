// `cashflow.view`: read only, the owner's session with the archive right (`bb` comes scoped).
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { cashflowRpcSchemas, type CashflowView } from "../../../core/cashflow/contract.ts";
import { cashflowView, type CashflowInput } from "../../../core/cashflow/view.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { dataVersion } from "../data-version.ts";
import { cashflowInput, type CashflowSourceDeps } from "./source.ts";

export type CashflowState = { input: CashflowInput; vat: { minor: string | null; label: string } | null; view: CashflowView };

/**
 * The cashflow counted once per data version and day, shared by «Обзор» and the tax deadlines of «Бюджет»: requests
 * that come while it is counted wait for the same result.
 */
export function cashflowState(deps: CashflowSourceDeps) {
  let cached: { stamp: string; value: Promise<CashflowState> } | undefined;
  return function state(): Promise<CashflowState> {
    const stamp = `${dataVersion(deps.db)}:${deps.today()}`;
    if (cached?.stamp === stamp) return cached.value;
    const entry = { stamp, value: (async () => {
      const raw = await cashflowInput(deps);
      const input = deps.targetExtras ? { ...raw, ...await deps.targetExtras(raw) } : raw;
      const vat = deps.vatLine?.(input) ?? null;
      return { input, vat, view: cashflowView(input.vat || !deps.vatLine ? input : { ...input, vatLine: vat }) };
    })() };
    // A read labels new operations once: the version after it is the one the next request sees.
    entry.value.then(() => { if (cached === entry) cached = { ...entry, stamp: `${dataVersion(deps.db)}:${deps.today()}` }; }, () => {
      if (cached === entry) cached = undefined;
    });
    cached = entry;
    return entry.value;
  };
}

export function registerCashflow(bb: BbPluginApi, state: () => Promise<CashflowState>, resolveActor: () => Actor) {
  bb.rpc.register(defineRpcContract(cashflowRpcSchemas), {
    async "cashflow.view"() {
      resolveActor();
      return (await state()).view;
    },
  });
}
