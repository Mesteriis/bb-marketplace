// The summary on top of «Обзор»: the chosen region and horizon live here; the money comes from the cashflow's own read,
// the forecast, the goals and the Bank of Russia rate from reads of their own, so no part waits for another.
// «Все» adds the two regions on the screen at the rate (A2); nothing of it is stored.
import { useMemo, useState } from "react";
import { cashflowViewSchema, type CashflowTarget, type CashflowView } from "../../../core/cashflow/contract.ts";
import { forecastRpcSchemas } from "../../../core/forecast/contract.ts";
import { russiaTaxRpcSchemas } from "../../../core/russia-tax/contract.ts";
import type { Resource } from "../../../ui/billing-archive/index.ts";
import { combinedCash, combinedForecast, rateLine } from "../../../ui/overview/combined-model.ts";
import type { Horizon } from "../../../ui/overview/forecast-model.ts";
import { OverviewSummary, type SummaryGoal, type SummaryRegion } from "../../../ui/overview/summary.ts";
import { amount } from "../../../ui/kit/money.ts";
import { SummaryUnavailable } from "../../../ui/overview/unavailable.ts";
import { InvoicesCard } from "../../../ui/overview/invoices-card.ts";
import "../../../ui/overview/summary.css";
import { useFinanceData, useLiveFinanceData } from "../finance-screens/resource.ts";
import { cashflowOpen } from "./cashflow.tsx";
import { ConnectedFreshness } from "./freshness.tsx";
import { sessionRegistry } from "./context-bar.tsx";
import type { LedgerScreenProps } from "./index.ts";
import { registrySchema } from "./registry-catalog.ts";
import { Attention } from "../../../ui/overview/attention.ts";
import { useAttentionSources } from "./attention-sources.ts";
import { OverviewInvoices } from "./overview-cards.tsx";
import { ConnectedSinceVisit } from "./since-visit.tsx";

function pick<T, R>(data: Resource<T>, take: (value: T) => R): Resource<R> {
  return data.status === "ready" ? { status: "ready", value: take(data.value) } : data;
}

/** Two reads as one: ready when both are; the first that is not names its state. */
function pair<A, B, R>(first: Resource<A>, second: Resource<B>, take: (a: A, b: B) => R): Resource<R> {
  if (first.status !== "ready") return first;
  if (second.status !== "ready") return second;
  return { status: "ready", value: take(first.value, second.value) };
}

/** «Обзор» (stage C): the summary alone. The owner's money as a whole needs the archive right. */
export function ConnectedOverviewHome(props: LedgerScreenProps) {
  // A session with the registry right alone starts here: it is led to the contract's month, where its data is.
  if (!props.session.scopes.includes("archive")) {
    return <SummaryUnavailable onMonth={props.session.scopes.includes("registry") ? () => props.navigate("month") : undefined} />;
  }
  return <OverviewHomeData {...props} />;
}

function OverviewHomeData({ call, session, navigate, setContext }: LedgerScreenProps) {
  const { data: cash, refresh: readCash } = useLiveFinanceData(async () => cashflowViewSchema.parse(await call("cashflow.view", {})));
  // The clients' names for the invoices card: the registry read the session already made; without the right — no names.
  const { data: registry } = useFinanceData(async () => session.scopes.includes("registry") ? registrySchema.parse(await sessionRegistry(session, call)) : undefined);
  const clients = useMemo(() => new Map(registry.status === "ready" && registry.value
    ? registry.value.clients.flatMap(row => row.kind === "client" ? [[row.id, row.name] as const] : []) : []), [registry]);
  return <OverviewSummaryPanel call={call} session={session} setContext={setContext} open={navigate} cash={cash} retryCash={() => { void readCash(); }}
    navigate={cashflowOpen({ navigate, setContext })} clients={clients} />;
}

function OverviewSummaryPanel({ call, session, setContext, open, cash, retryCash, navigate, clients }: Pick<LedgerScreenProps, "call" | "session" | "setContext"> & {
  cash: Resource<CashflowView>;
  /** Reads the money again: the freshness line's «Повторить» when that read failed. */
  retryCash(): void;
  navigate(target: CashflowTarget): void;
  /** Any section: the rows of «Требует внимания» lead beyond the cashflow's targets. */
  open: LedgerScreenProps["navigate"];
  /** The clients' names for the invoices card. */
  clients: ReadonlyMap<string, string>;
}) {
  const [region, setRegion] = useState<SummaryRegion>("ALL");
  const [horizon, setHorizon] = useState<Horizon>(3);
  const { data: forecast } = useLiveFinanceData(async () => forecastRpcSchemas["forecast.view"].output.parse(await call("forecast.view", {})));
  const { data: card } = useLiveFinanceData(async () => forecastRpcSchemas["forecast.card"].output.parse(await call("forecast.card", {})));
  const { data: rate } = useLiveFinanceData(async () => russiaTaxRpcSchemas["russiaTax.eurRateToday"].output.parse(await call("russiaTax.eurRateToday", {})));
  const goals = pick(card, view => (region === "ALL" ? ["ES", "RU"] as const : [region]).flatMap((id): SummaryGoal[] => {
    const goal = view[id].goal;
    return goal ? [{ goal, currency: view[id].currency }] : [];
  }));
  // Stage B: what waits for the owner does not depend on the region; invoices are issued in Spain and shown with it.
  // The counts are read once here: the card shows them and «С прошлого визита» compares them.
  const waiting = useAttentionSources({ call, session, navigate: open, setContext });
  const attention = <Attention sources={waiting.sources} onOpen={waiting.open} />;
  const since = <ConnectedSinceVisit call={call} cash={cash} forecast={forecast} attention={waiting.sources} navigate={open} openAttention={waiting.open} />;
  // The month of «Получено» is the server's day, which comes with the money; until then the card waits with it.
  const invoices = cash.status !== "ready" ? <InvoicesCard data={cash} onAll={() => open("invoices")} />
    : <OverviewInvoices call={call} navigate={open} clients={clients} today={cash.value.today}
      expected={pick(cash, view => amount(view.spain.envelopes.find(row => row.id === "receivable")?.minor ?? "0", "EUR"))} />;
  const onComposition = () => open("cashflow");
  // How fresh the sources are does not depend on the region either.
  const freshness = <ConnectedFreshness call={call} cash={cash} retryCash={retryCash} navigate={open} />;
  if (region !== "ALL") {
    return <OverviewSummary region={region} onComposition={onComposition} freshness={freshness} since={since} attention={attention} invoices={region === "ES" ? invoices : undefined} onRegion={setRegion} horizon={horizon} onHorizon={setHorizon}
      cash={pick(cash, view => region === "ES" ? view.spain : view.russia)}
      forecast={pick(forecast, view => view[region].base)} goals={goals} navigate={navigate} />;
  }
  return <OverviewSummary region="ALL" onComposition={onComposition} freshness={freshness} since={since} attention={attention} invoices={invoices} onRegion={setRegion} horizon={horizon} onHorizon={setHorizon}
    cash={pair(cash, rate, (view, quote) => combinedCash(view.spain, view.russia, quote.rate))}
    forecast={pair(forecast, rate, (view, quote) => combinedForecast(view.ES.base, view.RU.base, quote.rate))}
    goals={goals} equivalent={pick(rate, quote => rateLine(quote.rate))} forecastNote="рубли по курсу на сегодня"
    forecastEmpty={rate.status === "ready" && !rate.value.rate ? "Нет курса ЦБ РФ: сводный прогноз не считается." : undefined} navigate={navigate} />;
}
