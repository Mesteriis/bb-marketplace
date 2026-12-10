import type { ReactNode } from "react";
// «Кешфлоу» on «Обзор»: the owner's money by region, read once per opening of the section.
import { cashflowViewSchema, type CashflowTarget } from "../../../core/cashflow/contract.ts";
import { Cashflow } from "../../../ui/cashflow/index.tsx";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";
import { OverviewSummaryPanel } from "./overview-summary.tsx";

/** The summary and the cashflow share one read of the money. `after` — shown once the cashflow has come (the budget
 *  card): its request never delays the money of «Обзор». */
export function ConnectedCashflow({ call, session, navigate, setContext, after, clients, today }: Pick<LedgerScreenProps, "call" | "session" | "navigate" | "setContext"> & {
  after?: ReactNode; clients: ReadonlyMap<string, string>; today: string;
}) {
  const { data } = useFinanceData(async () => cashflowViewSchema.parse(await call("cashflow.view", {})));
  const open = (target: CashflowTarget) => {
    // «К возмещению» opens the expenses on their compensations.
    if (target === "expenses") setContext(current => ({ ...current, expenseFilter: "compensation" as const }));
    navigate(target);
  };
  return <><OverviewSummaryPanel call={call} session={session} setContext={setContext} open={navigate} cash={data} navigate={open} clients={clients} today={today} />
    <Cashflow data={data} navigate={open} />{data.status !== "loading" && after}</>;
}
