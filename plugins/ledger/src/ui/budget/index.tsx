// «Бюджет»: the month's family budget, Spain and Russia apart, with the mandatory payments, the limits and cash; the
// savings goals and the 12-month forecast on their own tabs.
import type { TaxLinkInput } from "../../core/budget/contract.ts";
import { useState } from "react";
import type { BudgetMonthView } from "../../core/budget/contract.ts";
import type { ForecastView } from "../../core/forecast/contract.ts";
import type { GoalsListView } from "../../core/goals/contract.ts";
import { Tabs } from "../kit/tabs.tsx";
import { ForecastPanel, type ForecastActions } from "./forecast.tsx";
import { GoalsPanel, type GoalActions } from "./goals.tsx";
import { MonthSwitcher } from "../kit/month-switcher.tsx";
import { Notice } from "../kit/notice.tsx";
import { CashCountDialog, type CashActions } from "./cash-count.tsx";
import type { CashBlockActions } from "./cash.tsx";
import { ExchangePanel, type ExchangeActions } from "./exchange.tsx";
import type { ExchangeDealsData } from "./exchange-deals.tsx";
import { LimitDialog, ProposalDialog, type LimitActions } from "./limits.tsx";
import { RegionBudget } from "./region.tsx";
import "./budget.css";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
type Region = "ES" | "RU";

export type BudgetTab = "month" | "goals" | "forecast";
export interface BudgetScreenProps extends LimitActions, CashActions, CashBlockActions, ExchangeActions, GoalActions, ForecastActions {
  tab: BudgetTab;
  onTab(tab: BudgetTab): void;
  goals: Resource<GoalsListView>;
  showArchived: boolean;
  onShowArchived(value: boolean): void;
  forecast: Resource<ForecastView>;
  /** The month's exchange deals (small slice 18); absent — the earlier pairs' form only. */
  exchangeDeals?: ExchangeDealsData | null;
  forecastRegion: Region;
  onForecastRegion(region: Region): void;
  month: string;
  onMonth(month: string): void;
  data: Resource<BudgetMonthView>;
  setMandatory(subscriptionId: string, mandatory: boolean | null): Promise<void>;
  /** The owner's word on a tax that «требует сверки», and taking it back. */
  taxLink(input: TaxLinkInput): Promise<void>;
  taxUnlink(obligation: string): Promise<void>;
  /** «Личные финансы» on the category's operations of the month (`null` — without a category). */
  openCategory(region: Region, category: string | null): void;
}

type Open =
  | { kind: "propose"; region: Region }
  | { kind: "limit"; region: Region; category?: string }
  | { kind: "count"; region: Region; wallet: string };

export function BudgetScreen(props: BudgetScreenProps) {
  const { data, month } = props;
  const [open, setOpen] = useState<Open | null>(null);
  const [error, setError] = useState("");
  const act = async (run: () => Promise<void>) => {
    setError("");
    try {
      await run();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };
  const view = data.status === "ready" ? data.value : null;
  return <section className="ledger-budget" aria-label="Бюджет">
    <Tabs label="Разделы бюджета" active={props.tab} onChange={id => props.onTab(id as BudgetTab)}
      tabs={[{ id: "month", label: "Месяц" }, { id: "goals", label: "Цели" }, { id: "forecast", label: "Прогноз" }]}>
      {error && props.tab !== "month" && <Notice tone="error">{error}</Notice>}
      {props.tab === "goals" && <GoalsPanel data={props.goals} archived={props.showArchived} onArchived={props.onShowArchived} actions={props}
        act={run => void act(run)} />}
      {props.tab === "forecast" && <ForecastPanel data={props.forecast} region={props.forecastRegion} onRegion={props.onForecastRegion} actions={props} />}
      {props.tab === "month" && <MonthTab {...props} open={open} setOpen={setOpen} error={error} act={act} />}
    </Tabs>
  </section>;
}

function MonthTab(props: BudgetScreenProps & { open: Open | null; setOpen(open: Open | null): void; error: string; act(run: () => Promise<void>): Promise<void> }) {
  const { data, month, open, setOpen, error, act } = props;
  const view = data.status === "ready" ? data.value : null;
  return <div className="ledger-budget-plan" aria-label="Бюджет месяца" role="region">
    <div className="ledger-budget-toolbar">
      <MonthSwitcher label="Месяц бюджета" month={month} onChange={props.onMonth} disabled={data.status === "loading"} />
      <p className="ledger-overview-muted">Испания и Россия отдельно, без пересчёта валют.</p>
    </div>
    {error && <Notice tone="error">{error}</Notice>}
    {data.status === "loading" && <p role="status" className="ledger-overview-muted">Загрузка бюджета…</p>}
    {data.status === "error" && <Notice tone="error" label="Бюджет">{data.message}</Notice>}
    {view && <div className="ledger-budget-regions">
      {(["ES", "RU"] as const).map(region => <RegionBudget key={region} view={view} region={region}
        notes={region === "ES" ? view.notes : []}
        onPropose={() => setOpen({ kind: "propose", region })}
        onLimit={category => setOpen({ kind: "limit", region, category })}
        onCount={wallet => setOpen({ kind: "count", region, wallet })}
        onCategory={category => props.openCategory(region, category)}
        onMandatory={(id, value) => act(() => props.setMandatory(id, value))}
        onTax={{ link: input => void act(() => props.taxLink(input)), unlink: obligation => void act(() => props.taxUnlink(obligation)) }}
        cash={props} act={run => void act(run)} />)}
    </div>}
    {view && <ExchangePanel view={view} deals={props.exchangeDeals} actions={props} act={run => void act(run)} />}
    {view && open?.kind === "propose" && <ProposalDialog month={month} region={open.region} categories={view.categories}
      actions={props} onClose={() => setOpen(null)} />}
    {view && open?.kind === "limit" && <LimitDialog month={month} region={open.region} category={open.category} view={view}
      actions={props} onClose={() => setOpen(null)} />}
    {view && open?.kind === "count" && <CashCountDialog wallet={view[open.region].cash.wallets.find(row => row.id === open.wallet)!}
      today={view.today} categories={view.categories} actions={props} onClose={() => setOpen(null)} />}
  </div>;
}
