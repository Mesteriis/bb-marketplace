// «Бюджет»: the month's family budget, Spain and Russia apart, with the mandatory payments, the limits and cash.
import { useState } from "react";
import type { BudgetMonthView } from "../../core/budget/contract.ts";
import { MonthSwitcher } from "../kit/month-switcher.tsx";
import { Notice } from "../kit/notice.tsx";
import { CashCountDialog, type CashActions } from "./cash-count.tsx";
import { LimitDialog, ProposalDialog, type LimitActions } from "./limits.tsx";
import { RegionBudget } from "./region.tsx";
import "./budget.css";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
type Region = "ES" | "RU";

export interface BudgetScreenProps extends LimitActions, CashActions {
  month: string;
  onMonth(month: string): void;
  data: Resource<BudgetMonthView>;
  setMandatory(subscriptionId: string, mandatory: boolean | null): Promise<void>;
  createWallet(region: Region): Promise<void>;
  confirmCash(operation: { account: string; id: string }, wallet: string): Promise<void>;
  dismissCash(operation: { account: string; id: string }): Promise<void>;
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
  return <section className="ledger-budget" aria-label="Бюджет месяца">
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
        onWallet={() => act(() => props.createWallet(region))}
        onConfirmCash={(operation, wallet) => act(() => props.confirmCash(operation, wallet))}
        onDismissCash={operation => act(() => props.dismissCash(operation))} />)}
    </div>}
    {view && open?.kind === "propose" && <ProposalDialog month={month} region={open.region} categories={view.categories}
      actions={props} onClose={() => setOpen(null)} />}
    {view && open?.kind === "limit" && <LimitDialog month={month} region={open.region} category={open.category} view={view}
      actions={props} onClose={() => setOpen(null)} />}
    {view && open?.kind === "count" && <CashCountDialog wallet={view[open.region].cash.wallets.find(row => row.id === open.wallet)!}
      today={view.today} categories={view.categories} actions={props} onClose={() => setOpen(null)} />}
  </section>;
}
