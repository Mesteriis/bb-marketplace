// `cashflow.view`: read only, the owner's session with the archive right (`bb` comes scoped).
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { cashflowRpcSchemas, type CashflowView } from "../../../core/cashflow/contract.ts";
import { cashflowView, type CashflowInput } from "../../../core/cashflow/view.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { dataVersion } from "../data-version.ts";
import { cashflowInput, type CashflowSourceDeps } from "./source.ts";
import { taxState, type TaxState } from "./tax-state.ts";

export type CashflowState = { input: CashflowInput; vat: { minor: string | null; label: string } | null; view: CashflowView; taxes: TaxState };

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
      // One distribution of every tax payment over every obligation: «Обзор», the budget and the forecast read it.
      const taxes = await taxState(input, deps);
      const vat = deps.vatQuarters ? taxes.vatLine : deps.vatLine?.(input) ?? null;
      const settled = { ...input, taxSettlement: taxes.settlement };
      return { input, vat, taxes, view: cashflowView(input.vat || (!deps.vatLine && !deps.vatQuarters) ? settled : { ...settled, vatLine: vat }) };
    })() };
    // Valid for the version it started on only: the accounts are read before the first read labels and syncs them, so a
    // read that wrote anything is counted again by the next request.
    entry.value.catch(() => { if (cached === entry) cached = undefined; });
    cached = entry;
    return entry.value;
  };
}

export function registerCashflow(bb: BbPluginApi, state: () => Promise<CashflowState>, resolveActor: () => Actor,
  /** What the year's estimate does not count yet, shown among its notes (the estimate itself unchanged). */
  unaccounted: (year: number) => string[] = () => []) {
  bb.rpc.register(defineRpcContract(cashflowRpcSchemas), {
    async "cashflow.view"() {
      resolveActor();
      const { view } = await state();
      const notes = unaccounted(view.taxTarget.year);
      return notes.length ? { ...view, taxTarget: { ...view.taxTarget, notes: [...view.taxTarget.notes, ...notes] } } : view;
    },
  });
}
