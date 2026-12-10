// The summary on top of «Обзор»: the chosen region and horizon live here; the money comes from the cashflow's own read,
// the forecast and the goal from two reads of their own, so no part waits for another.
import { useState } from "react";
import type { CashflowTarget, CashflowView } from "../../../core/cashflow/contract.ts";
import { forecastRpcSchemas } from "../../../core/forecast/contract.ts";
import type { Resource } from "../../../ui/billing-archive/index.ts";
import type { Horizon } from "../../../ui/overview/forecast-model.ts";
import { OverviewSummary, type SummaryRegion } from "../../../ui/overview/summary.ts";
import "../../../ui/overview/summary.css";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

function pick<T, R>(data: Resource<T>, take: (value: T) => R): Resource<R> {
  return data.status === "ready" ? { status: "ready", value: take(data.value) } : data;
}

export function OverviewSummaryPanel({ call, cash, navigate }: Pick<LedgerScreenProps, "call"> & {
  cash: Resource<CashflowView>;
  navigate(target: CashflowTarget): void;
}) {
  const [region, setRegion] = useState<SummaryRegion>("ES");
  const [horizon, setHorizon] = useState<Horizon>(3);
  const { data: forecast } = useFinanceData(async () => forecastRpcSchemas["forecast.view"].output.parse(await call("forecast.view", {})));
  const { data: card } = useFinanceData(async () => forecastRpcSchemas["forecast.card"].output.parse(await call("forecast.card", {})));
  return <OverviewSummary region={region} onRegion={setRegion} horizon={horizon} onHorizon={setHorizon}
    cash={pick(cash, view => region === "ES" ? view.spain : view.russia)}
    forecast={pick(forecast, view => view[region].base)} goal={pick(card, view => view[region].goal)} navigate={navigate} />;
}
