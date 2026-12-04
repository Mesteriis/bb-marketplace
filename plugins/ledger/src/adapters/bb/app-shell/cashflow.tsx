import type { ReactNode } from "react";
// «Кешфлоу» on «Обзор»: the owner's money by region, read once per opening of the section.
import { cashflowViewSchema } from "../../../core/cashflow/contract.ts";
import { Cashflow } from "../../../ui/cashflow/index.tsx";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

/** `after` — shown once the cashflow has come (the budget card): its request never delays the money of «Обзор». */
export function ConnectedCashflow({ call, navigate, setContext, after }: Pick<LedgerScreenProps, "call" | "navigate" | "setContext"> & { after?: ReactNode }) {
  const { data } = useFinanceData(async () => cashflowViewSchema.parse(await call("cashflow.view", {})));
  return <><Cashflow data={data} navigate={target => {
    // «К возмещению» opens the expenses on their compensations.
    if (target === "expenses") setContext(current => ({ ...current, expenseFilter: "compensation" as const }));
    navigate(target);
  }} />{data.status !== "loading" && after}</>;
}
