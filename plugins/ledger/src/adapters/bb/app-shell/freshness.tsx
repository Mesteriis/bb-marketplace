// «Свежесть данных» of «Обзор»: the sources' own states read beside the money (the ZenMoney status, the two official
// rates), and «Обновить всё» — the calls the owner already has on «ZenMoney» and in «Настройки», run together. Nothing
// new on the server. After a run the open screens read again through the plugin's one signal (`client/live.ts`).
import { useEffect, useReducer, useRef, useState } from "react";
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

/** How often an open screen looks at the clock again: a sync grows old, and a day turns, without any read. */
const clockTickMs = 60_000;
/** A source's own state for the line: what was read, or — the read failed — its error for the source's row. */
function source<T, R>(data: Resource<T>, take: (value: T) => R): R | { failed: string } | undefined {
  return data.status === "ready" ? take(data.value) : data.status === "error" ? { failed: data.message } : undefined;
}

export function ConnectedFreshness({ call, cash, retryCash, navigate }: Pick<LedgerScreenProps, "call" | "navigate"> & {
  /** The money «Обзор» already reads: the accounts' balances with their days. */
  cash: Resource<CashflowView>; retryCash(): void;
}) {
  const zen = useLiveFinanceData(async () => zenmoneyRpcSchemas["zenmoney.view"].output.parse(await call("zenmoney.view", {})).status);
  const ecb = useLiveFinanceData(async () => spainTaxRpcSchemas["spainTax.ecbRates"].output.parse(await call("spainTax.ecbRates", {})));
  const cbr = useLiveFinanceData(async () => russiaTaxRpcSchemas["russiaTax.cbrHistory"].output.parse(await call("russiaTax.cbrHistory", {})));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ said: string; problem?: string }>({ said: "" });

  const [, tick] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const timer = setInterval(tick, clockTickMs);
    return () => clearInterval(timer);
  }, []);
  const shown = useRef(true);
  useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);

  // The balances come with the money: without it there is nothing to say. A source of its own that failed to read
  // says so in its row and hides nothing else; until every source answered the line waits.
  const accounts = cash.status === "ready" ? [...cash.value.spain.lines, ...cash.value.russia.lines].map(line => (
    { title: line.title, stale: line.stale, empty: line.minor === null, on: line.on, bound: line.origin?.bound ?? false })) : [];
  // ZenMoney is told of once it was set up or keeps an account — also when it is not connected any more.
  const sync = source(zen.data, status => status.connected || status.needsReconnect || status.configured || accounts.some(account => account.bound) ? status : null);
  const ecbState = source(ecb.data, view => ({ loadedToday: view.loadedToday, error: ecbError(view) }));
  const cbrState = source(cbr.data, view => ({ loadedToday: view.loadedToday, error: view.run?.error ?? null }));
  const data = cash.status !== "ready" ? cash : sync === undefined || ecbState === undefined || cbrState === undefined ? { status: "loading" as const }
    : { status: "ready" as const, value: freshness({ today: cash.value.today, now: new Date().toISOString(), accounts, sync, ecb: ecbState, cbr: cbrState }) };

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
    // The money, the forecast and whatever else is open read again — also when the owner has left «Обзор» meanwhile.
    live.signal();
    if (!shown.current) return;
    setResult(refreshSaid(results));
    setBusy(false);
  }

  return <FreshnessLine data={data} busy={busy} said={result.said} problem={result.problem} open={navigate}
    refresh={() => { if (data.status === "ready") void refreshAll(data.value.steps); }}
    retry={retryCash} />;
}
