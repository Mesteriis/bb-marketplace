// «Свежесть данных» of «Обзор»: the sources' own states read beside the money (the ZenMoney status, the two official
// rates), and «Обновить всё» — the calls the owner already has on «ZenMoney» and in «Настройки», run together. Nothing
// new on the server. After a run the open screens read again through the plugin's one signal (`client/live.ts`).
import { useState } from "react";
import type { CashflowView } from "../../../core/cashflow/contract.ts";
import { russiaTaxRpcSchemas } from "../../../core/russia-tax/contract.ts";
import { spainTaxRpcSchemas, type EcbRatesView } from "../../../core/spain-tax/contract.ts";
import { zenmoneyRpcSchemas } from "../../../core/zenmoney/contract.ts";
import type { Resource } from "../../../ui/billing-archive/index.ts";
import { FreshnessLine } from "../../../ui/freshness/index.tsx";
import { freshness, refreshSaid, type FreshnessStep } from "../../../ui/freshness/model.ts";
import { LedgerClientError } from "../client/index.ts";
import { live } from "../client/live.ts";
import { useLiveFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

const ecbError = (view: EcbRatesView) => view.last?.error ?? view.currencies.find(row => row.error)?.error ?? null;
const reason = (error: unknown) => error instanceof LedgerClientError ? error.reason ?? error.message : error instanceof Error ? error.message : undefined;

export function ConnectedFreshness({ call, cash, navigate }: Pick<LedgerScreenProps, "call" | "navigate"> & { cash: Resource<CashflowView> }) {
  const zen = useLiveFinanceData(async () => zenmoneyRpcSchemas["zenmoney.view"].output.parse(await call("zenmoney.view", {})).status);
  const ecb = useLiveFinanceData(async () => spainTaxRpcSchemas["spainTax.ecbRates"].output.parse(await call("spainTax.ecbRates", {})));
  const cbr = useLiveFinanceData(async () => russiaTaxRpcSchemas["russiaTax.cbrHistory"].output.parse(await call("russiaTax.cbrHistory", {})));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ said: string; problem?: string }>({ said: "" });

  // A source that failed to read names itself; until all four are read the line waits.
  const failed = [cash, zen.data, ecb.data, cbr.data].find((part): part is { status: "error"; message: string } => part.status === "error");
  const data = failed ?? (cash.status === "ready" && zen.data.status === "ready" && ecb.data.status === "ready" && cbr.data.status === "ready" ? { status: "ready" as const, value: freshness({
      today: cash.value.today, now: new Date().toISOString(),
      accounts: [...cash.value.spain.lines, ...cash.value.russia.lines].map(line => ({ title: line.title, stale: line.stale, on: line.on, bound: line.origin?.bound ?? false })),
      sync: zen.data.value.connected || zen.data.value.needsReconnect ? zen.data.value : null,
      ecb: { loadedToday: ecb.data.value.loadedToday, error: ecbError(ecb.data.value) },
      cbr: { loadedToday: cbr.data.value.loadedToday, error: cbr.data.value.run?.error ?? null },
    }) } : { status: "loading" as const });

  // Each source is asked on its own: one's refusal does not stop the others. A rates' load that failed still answers
  // with the source's state, so its own error is read from the answer.
  const run: Record<FreshnessStep, () => Promise<string | null>> = {
    sync: async () => { await call("zenmoney.sync", {}); return null; },
    ecb: async () => ecbError(spainTaxRpcSchemas["spainTax.refreshEcbRates"].output.parse(await call("spainTax.refreshEcbRates", {}))),
    cbr: async () => russiaTaxRpcSchemas["russiaTax.refreshCbrHistory"].output.parse(await call("russiaTax.refreshCbrHistory", {})).run?.error ?? null,
  };
  async function refreshAll(steps: readonly FreshnessStep[]) {
    if (busy) return;
    setBusy(true);
    setResult({ said: "" });
    const results = await Promise.all(steps.map(async id => {
      try {
        const failed = await run[id]();
        return failed ? { id, ok: false, reason: failed } : { id, ok: true };
      } catch (error) {
        const why = reason(error);
        return { id, ok: false, ...why ? { reason: why } : {} };
      }
    }));
    await Promise.all([zen.refresh(), ecb.refresh(), cbr.refresh()]);
    // The money, the forecast and whatever else is open read again.
    live.signal();
    setResult(refreshSaid(results));
    setBusy(false);
  }

  return <FreshnessLine data={data} busy={busy} said={result.said} problem={result.problem} open={navigate}
    refresh={() => { if (data.status === "ready") void refreshAll(data.value.steps); }}
    retry={() => { void zen.refresh(); void ecb.refresh(); void cbr.refresh(); }} />;
}
