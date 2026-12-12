// «Бюджет»: budget.* and the wallets' accounts.* behind the screen, and the compact card of «Обзор».
import { ForecastPanel } from "../../../ui/budget/forecast.tsx";
import { useEffect, useRef, useState } from "react";
import { cashRpcSchemas } from "../../../core/accounts/cash-contract.ts";
import { budgetRpcSchemas } from "../../../core/budget/contract.ts";
import { cashflowViewSchema } from "../../../core/cashflow/contract.ts";
import { exchangeDealRpcSchemas } from "../../../core/personal/exchange-deal.ts";
import { forecastRpcSchemas } from "../../../core/forecast/contract.ts";
import { goalsRpcSchemas } from "../../../core/goals/contract.ts";
import type { BudgetTab } from "../../../ui/budget/index.tsx";
import { civilDay } from "../../../core/time/calendar.ts";
import { BudgetScreen } from "../../../ui/budget/index.tsx";
import { BudgetCard } from "../../../ui/budget/card.tsx";
import { nearBudget, nearEnvelopes, nearEnvelopesBoth, nearForecast } from "../../../ui/budget/near-model.ts";
import { WatchedNearCard } from "../../../ui/shell/near-watched.ts";
import { WidePage } from "../../../ui/shell/wide-page.ts";
import "../../../ui/shell/near.css";
import "../../../ui/shell/wide-page.css";
import { Notice } from "../../../ui/kit/notice.tsx";
import { LedgerClientError } from "../client/index.ts";
import { useFinanceData, useLiveFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

/** The server's own text for a refused change, the client's general text otherwise. */
async function explained<T>(request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    if (error instanceof LedgerClientError && error.reason) throw new Error(error.reason);
    throw error;
  }
}
const thisMonth = () => civilDay(new Date(), "Europe/Madrid").slice(0, 7);
type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };

/** Loaded the first time `active` turns on (a tab opened), then kept; `refresh` loads it again with the latest inputs. */
function useLazyData<T>(load: () => Promise<T>, active: boolean) {
  const [data, setData] = useState<Resource<T>>({ status: "loading" });
  const sequence = useRef(0);
  const loaded = useRef(false);
  const latest = useRef(load);
  latest.current = load;
  async function refresh() {
    loaded.current = true;
    const started = ++sequence.current;
    try {
      const value = await latest.current();
      if (started === sequence.current) setData({ status: "ready", value });
    } catch (error) {
      if (started === sequence.current) setData({ status: "error", message: error instanceof Error ? error.message : "Не удалось загрузить данные Ledger." });
    }
  }
  useEffect(() => {
    if (active && !loaded.current) void refresh();
  }, [active]);
  useEffect(() => () => { sequence.current++; }, []);
  return { data, refresh: () => loaded.current ? refresh() : Promise.resolve() };
}

/** «Прогноз» of «Cash Flow»: the 12 months with «что если». The scenario lives while the screen is open and is never saved. */
export function ConnectedForecast({ call, session, navigate }: LedgerScreenProps) {
  if (!session.scopes.includes("archive")) return <Notice tone="warning">Прогноз доступен с правом на архив.</Notice>;
  return <ForecastData call={call} navigate={navigate} />;
}

const ready = <T, R>(data: Resource<T>, pick: (value: T) => R): Resource<R> => data.status === "ready" ? { status: "ready", value: pick(data.value) } : data;

function ForecastData({ call, navigate }: Pick<LedgerScreenProps, "call" | "navigate">) {
  const [region, setRegion] = useState<"ES" | "RU">("ES");
  // The wide dashboard: «Бюджет» and «Конверты» beside the forecast, each from its own screen's read.
  const { data: month } = useLiveFinanceData(async () => budgetRpcSchemas["budget.month"].output.parse(await explained(call("budget.month", { month: thisMonth() }))));
  const { data: cash } = useLiveFinanceData(async () => cashflowViewSchema.parse(await explained(call("cashflow.view", {}))));
  const near = <>
    <WatchedNearCard title="Бюджет" subject={region} data={ready(month, view => nearBudget(view, region))} onOpen={() => navigate("budget")} />
    <WatchedNearCard title="Конверты" subject={region} data={ready(cash, view => nearEnvelopes(region === "ES" ? view.spain : view.russia))} onOpen={() => navigate("cashflow")} />
  </>;
  const scenario = useRef<object | null>(null);
  const { data, refresh } = useFinanceData(async () => forecastRpcSchemas["forecast.view"].output.parse(
    await explained(call("forecast.view", scenario.current ? { scenario: scenario.current } : {}))));
  return <ForecastPanel data={data} region={region} onRegion={setRegion} near={near} actions={{ onScenario: value => {
    scenario.current = value;
    void refresh();
  } }} />;
}

export function ConnectedBudget({ call, session, navigate, setContext }: LedgerScreenProps) {
  if (!session.scopes.includes("archive")) return <Notice tone="warning">Бюджет доступен с правом на архив.</Notice>;
  return <BudgetData call={call} navigate={navigate} setContext={setContext} />;
}

function BudgetData({ call, navigate, setContext }: Pick<LedgerScreenProps, "call" | "navigate" | "setContext">) {
  const [month, setMonth] = useState(thisMonth);
  const { data, refresh } = useFinanceData(async () =>
    budgetRpcSchemas["budget.month"].output.parse(await call("budget.month", { month })));
  const shown = useRef(month);
  useEffect(() => {
    if (shown.current !== month) void refresh();
    shown.current = month;
  }, [month]);
  const [tab, setTab] = useState<BudgetTab>("month");
  const [showArchived, setShowArchived] = useState(false);
  const goals = useLazyData(async () => goalsRpcSchemas["goals.list"].output.parse(
    await call("goals.list", { includeArchived: showArchived })), tab === "goals");
  // The month's exchange deals (small slice 18), loaded beside the month.
  const deals = useLazyData(async () => exchangeDealRpcSchemas["personal.exchangeDeals"].output.parse(
    await call("personal.exchangeDeals", { month })), true);
  const dealsMonth = useRef(month);
  useEffect(() => {
    if (dealsMonth.current !== month) void deals.refresh();
    dealsMonth.current = month;
  }, [month]);
  const archivedShown = useRef(showArchived);
  useEffect(() => {
    if (archivedShown.current !== showArchived) void goals.refresh();
    archivedShown.current = showArchived;
  }, [showArchived]);
  // The wide dashboard: «Прогноз» (its light read) and «Конверты» beside the budget, each from its own screen's read.
  // They are read again with the page after every change made on it (review of W2b): a goal, a count of cash or a
  // transfer to the wallet changes their sums too, and two different numbers must not stand side by side.
  const plan = useLiveFinanceData(async () => forecastRpcSchemas["forecast.card"].output.parse(await explained(call("forecast.card", {}))));
  const cash = useLiveFinanceData(async () => cashflowViewSchema.parse(await explained(call("cashflow.view", {}))));
  const neighbours = () => Promise.all([plan.refresh(), cash.refresh()]);
  const change = async (method: string, input: object) => {
    await explained(call(method, input));
    await Promise.all([refresh(), goals.refresh(), deals.refresh(), neighbours()]);
  };
  // The budget may be turned to a past month; the neighbours always show today's state and say so.
  const near = <>
    <WatchedNearCard title="Прогноз" stamp="сейчас" subject="now" data={ready(plan.data, nearForecast)} onOpen={() => navigate("forecast")} />
    <WatchedNearCard title="Конверты" stamp="сейчас" subject="now" data={ready(cash.data, nearEnvelopesBoth)} onOpen={() => navigate("cashflow")} />
  </>;
  return <WidePage near={near}><BudgetScreen month={month} onMonth={setMonth} data={data}
    tab={tab} onTab={setTab} goals={goals.data} showArchived={showArchived} onShowArchived={setShowArchived}
    exchangeDeals={deals.data.status === "ready" ? deals.data.value : null}
    saveGoal={input => change("goals.save", input)}
    archiveGoal={(id, archived) => change("goals.archive", { id, archived })}
    allocate={(account, rows) => change("goals.allocate", { account, rows })}
    proposeLimits={async region => budgetRpcSchemas["budget.proposeLimits"].output.parse(
      await explained(call("budget.proposeLimits", { month, region })))}
    saveLimits={(region, from, limits) => change("budget.saveLimits", { region, from, limits })}
    setMandatory={(subscriptionId, mandatory) => change("budget.setMandatory", { subscriptionId, mandatory })}
    taxLink={input => change("budget.taxLink", input)}
    taxUnlink={obligation => change("budget.taxUnlink", { obligation })}
    openWallet={async (region, opening) => {
      const currency = region === "ES" ? "EUR" : "RUB";
      const wallet = await explained(call("accounts.create", { bank: `Наличные ${currency}`, country: region, purpose: "personal", kind: "cash",
        currencies: [currency] })) as { id: string };
      if (opening) {
        const preview = cashRpcSchemas["accounts.previewCashCount"].output.parse(await explained(call("accounts.previewCashCount",
          { wallet: wallet.id, on: opening.on, minor: opening.minor })));
        await explained(call("accounts.applyCashCount", { wallet: wallet.id, on: opening.on, minor: opening.minor, confirmation: preview.token,
          lines: [], ...opening.explanation ? { explanation: opening.explanation } : {} }));
      }
      await Promise.all([refresh(), neighbours()]);
    }}
    previewBatch={async (region, from, through) => cashRpcSchemas["accounts.previewCashBatch"].output.parse(
      await explained(call("accounts.previewCashBatch", { region, ...from ? { from } : {}, ...through ? { through } : {} })))}
    confirmBatch={(region, confirmation, from, through, recount) => change("accounts.confirmCashBatch",
      { region, confirmation, ...from ? { from } : {}, ...through ? { through } : {}, ...recount ? { recount } : {} })}
    addSource={input => change("accounts.addCashSource", { id: crypto.randomUUID(), ...input })}
    linkExchange={(from, to) => change("personal.linkExchange", { from: { account: from.account, id: from.id }, to: { account: to.account, id: to.id } })}
    unlinkExchange={(from, to) => change("personal.unlinkExchange", { from: { account: from.account, id: from.id }, to: { account: to.account, id: to.id } })}
    exchangeCandidates={async debit => exchangeDealRpcSchemas["personal.exchangeCandidates"].output.parse(
      await explained(call("personal.exchangeCandidates", { debit: { account: debit.account, id: debit.id } }))).items}
    createExchangeDeal={input => change("personal.createExchangeDeal", input)}
    closeExpected={(deal, expected, operation) => change("personal.closeExpected", { deal, expected, operation: { account: operation.account, id: operation.id } })}
    removeExpected={(deal, expected) => change("personal.removeExpected", { deal, expected })}
    cancelExchangeDeal={deal => change("personal.cancelExchangeDeal", { deal })}
    confirmCash={(operation, wallet, recount) => change("accounts.confirmCash", { operation, ...wallet ? { wallet } : {}, ...recount ? { recount } : {} })}
    dismissCash={operation => change("accounts.dismissCash", { operation })}
    previewCount={async (wallet, on, minor) => cashRpcSchemas["accounts.previewCashCount"].output.parse(
      await explained(call("accounts.previewCashCount", { wallet, on, minor })))}
    applyCount={input => change("accounts.applyCashCount", input)}
    openCategory={(region, category) => {
      setContext(current => ({ ...current, personalFilter: { region, month, category: category ?? "none" } }));
      navigate("personal");
    }} /></WidePage>;
}

/** «Бюджет месяца» on «Обзор»: its own read, beside the cashflow, so the overview does not wait for it. */
export function ConnectedBudgetCard({ call, navigate }: Pick<LedgerScreenProps, "call" | "navigate">) {
  const { data } = useLiveFinanceData(async () =>
    budgetRpcSchemas["budget.card"].output.parse(await call("budget.card", { month: thisMonth() })));
  // The nearest goal and the first dip: a light read of its own, after the budget card.
  const { data: plan } = useLiveFinanceData(async () => forecastRpcSchemas["forecast.card"].output.parse(await call("forecast.card", {})));
  return <BudgetCard data={data} plan={plan} open={() => navigate("budget")} />;
}
