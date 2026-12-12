// «Конверты» (the area «Cash Flow»): the owner's money by region with its envelopes and the year's tax target, then the
// month's budget card. Until stage C of the overview's redesign this block stood on «Обзор», under the summary.
import { cashflowViewSchema, type CashflowTarget } from "../../../core/cashflow/contract.ts";
import { Cashflow } from "../../../ui/cashflow/index.tsx";
import { Notice } from "../../../ui/kit/notice.tsx";
import { WidePage } from "../../../ui/shell/wide-page.ts";
import { useLiveFinanceData } from "../finance-screens/resource.ts";
import "../../../ui/shell/wide-page.css";
import { ConnectedBudgetCard } from "./budget.tsx";
import type { LedgerScreenProps } from "./index.ts";

/** A figure's way to its source; «К возмещению» opens the expenses on their compensations. */
export function cashflowOpen({ navigate, setContext }: Pick<LedgerScreenProps, "navigate" | "setContext">) {
  return (target: CashflowTarget) => {
    if (target === "expenses") setContext(current => ({ ...current, expenseFilter: "compensation" as const }));
    navigate(target);
  };
}

export function ConnectedCashflow(props: LedgerScreenProps) {
  if (!props.session.scopes.includes("archive")) return <Notice tone="warning">Конверты доступны с правом на архив.</Notice>;
  return <CashflowData {...props} />;
}

/** The budget card comes once the cashflow has: its request never delays the regions' money. */
function CashflowData({ call, navigate, setContext }: Pick<LedgerScreenProps, "call" | "navigate" | "setContext">) {
  const { data } = useLiveFinanceData(async () => cashflowViewSchema.parse(await call("cashflow.view", {})));
  // The wide dashboard: «Бюджет месяца» (it carries the forecast's nearest goal and first dip too) stands beside the
  // regions from 1500 px of the pane and under them below, as before.
  return <WidePage near={data.status !== "loading" && <ConnectedBudgetCard call={call} navigate={navigate} />}>
    <Cashflow data={data} navigate={cashflowOpen({ navigate, setContext })} />
  </WidePage>;
}
