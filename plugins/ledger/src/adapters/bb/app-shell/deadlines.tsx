// «Сроки» of Inbox: four reads that exist, each on its own — the tax target of «Конверты», the subscriptions' charges
// for thirty days, the contracts' notices still ahead (with the registry right), the radar's dates. Nothing is written.
import { cashflowViewSchema } from "../../../core/cashflow/contract.ts";
import { contractActionRpcSchemas } from "../../../core/contract-review/package-run.ts";
import { radarRpcSchemas } from "../../../core/radar/contract.ts";
import { subscriptionRpcSchemas } from "../../../core/subscriptions/contract.ts";
import { Deadlines } from "../../../ui/deadlines/index.tsx";
import { deadlineDays, type DeadlineRow } from "../../../ui/deadlines/model.ts";
import { Notice } from "../../../ui/kit/notice.tsx";
import { useLiveFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

export function ConnectedDeadlines({ call, session, navigate, setContext }: LedgerScreenProps) {
  const archive = session.scopes.includes("archive"), registry = session.scopes.includes("registry");
  const cash = useLiveFinanceData(async () => archive ? cashflowViewSchema.parse(await call("cashflow.view", {})) : null);
  const subscriptions = useLiveFinanceData(async () => archive
    ? subscriptionRpcSchemas["subscriptions.forecast"].output.parse(await call("subscriptions.forecast", { horizon: "30d" })).payments : []);
  const contracts = useLiveFinanceData(async () => registry
    ? contractActionRpcSchemas["contractActions.pending"].output.parse(await call("contractActions.pending", {})).items : []);
  const radar = useLiveFinanceData(async () => archive
    ? radarRpcSchemas["radar.summary"].output.parse(await call("radar.summary", {})).header.deadlines : []);
  if (!archive) return <Notice tone="warning">Сроки доступны с правом на архив.</Notice>;
  const parts = [["налоги", cash.data], ["подписки", subscriptions.data], ["договоры", contracts.data], ["радар", radar.data]] as const;
  const failed = parts.flatMap(([name, data]) => data.status === "error" ? [`${name} — ${data.message}`] : []);
  const ready = <T,>(data: { status: string; value?: T }, empty: T): T => data.status === "ready" ? data.value as T : empty;
  // The server's day comes with the money; without it the browser's day stands in, and the taxes are named as not read.
  const view = cash.data.status === "ready" ? cash.data.value : null;
  const days = view || cash.data.status === "error" ? deadlineDays({
    today: view?.today ?? new Date().toISOString().slice(0, 10), tax: view?.taxTarget ?? null,
    subscriptions: ready(subscriptions.data, []), contracts: ready(contracts.data, []), radar: ready(radar.data, []),
  }) : [];
  const open = (row: DeadlineRow) => {
    if (row.target === "contracts" && row.contractId && row.clientId) {
      const item = ready(contracts.data, []).find(one => one.contractId === row.contractId);
      if (item) setContext(current => ({ ...current, client: { id: item.clientId, label: item.clientName }, contract: { id: item.contractId, label: item.reference },
        project: undefined, account: undefined, reviewTab: true }));
    }
    navigate(row.target);
  };
  return <Deadlines days={days} failed={failed} note={registry ? undefined : "Уведомления по договорам не показаны: нужно право на реестр."} loading={parts.some(([, data]) => data.status === "loading")} open={open}
    retry={() => { for (const part of [cash, subscriptions, contracts, radar]) if (part.data.status === "error") void part.refresh(); }} />;
}
