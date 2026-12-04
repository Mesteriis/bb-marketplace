// «Бюджет»: budget.* and the wallets' accounts.* behind the screen, and the compact card of «Обзор».
import { useEffect, useRef, useState } from "react";
import { cashRpcSchemas } from "../../../core/accounts/cash-contract.ts";
import { budgetRpcSchemas } from "../../../core/budget/contract.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { BudgetScreen } from "../../../ui/budget/index.tsx";
import { BudgetCard } from "../../../ui/budget/card.tsx";
import { Notice } from "../../../ui/kit/notice.tsx";
import { LedgerClientError } from "../client/index.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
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
  const change = async (method: string, input: object) => {
    await explained(call(method, input));
    await refresh();
  };
  return <BudgetScreen month={month} onMonth={setMonth} data={data}
    proposeLimits={async region => budgetRpcSchemas["budget.proposeLimits"].output.parse(
      await explained(call("budget.proposeLimits", { month, region })))}
    saveLimits={(region, from, limits) => change("budget.saveLimits", { region, from, limits })}
    setMandatory={(subscriptionId, mandatory) => change("budget.setMandatory", { subscriptionId, mandatory })}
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
      await refresh();
    }}
    previewBatch={async (region, from, through) => cashRpcSchemas["accounts.previewCashBatch"].output.parse(
      await explained(call("accounts.previewCashBatch", { region, ...from ? { from } : {}, ...through ? { through } : {} })))}
    confirmBatch={(region, confirmation, from, through, recount) => change("accounts.confirmCashBatch",
      { region, confirmation, ...from ? { from } : {}, ...through ? { through } : {}, ...recount ? { recount } : {} })}
    addSource={input => change("accounts.addCashSource", { id: crypto.randomUUID(), ...input })}
    linkExchange={(from, to) => change("personal.linkExchange", { from: { account: from.account, id: from.id }, to: { account: to.account, id: to.id } })}
    unlinkExchange={(from, to) => change("personal.unlinkExchange", { from: { account: from.account, id: from.id }, to: { account: to.account, id: to.id } })}
    confirmCash={(operation, wallet, recount) => change("accounts.confirmCash", { operation, ...wallet ? { wallet } : {}, ...recount ? { recount } : {} })}
    dismissCash={operation => change("accounts.dismissCash", { operation })}
    previewCount={async (wallet, on, minor) => cashRpcSchemas["accounts.previewCashCount"].output.parse(
      await explained(call("accounts.previewCashCount", { wallet, on, minor })))}
    applyCount={input => change("accounts.applyCashCount", input)}
    openCategory={(region, category) => {
      setContext(current => ({ ...current, personalFilter: { region, month, category: category ?? "none" } }));
      navigate("personal");
    }} />;
}

/** «Бюджет месяца» on «Обзор»: its own read, beside the cashflow, so the overview does not wait for it. */
export function ConnectedBudgetCard({ call, navigate }: Pick<LedgerScreenProps, "call" | "navigate">) {
  const { data } = useFinanceData(async () =>
    budgetRpcSchemas["budget.card"].output.parse(await call("budget.card", { month: thisMonth() })));
  return <BudgetCard data={data} open={() => navigate("budget")} />;
}
