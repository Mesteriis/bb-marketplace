import { money } from "../../../ui/expense-reconciliation/controls.ts";
import { bankRpcContract } from "../composition/bank-contract.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

export function OverviewReconciliation({ call, navigate, account, clientId, contractId, month }:
  Pick<LedgerScreenProps, "call" | "navigate"> & {
    account: string; clientId: string; contractId: string; month: string;
  }) {
  const { data } = useFinanceData(async () => {
    const rows = bankRpcContract["bank.unmatched"].output.parse(
      await call("bank.unmatched", { account, clientId, contractId }),
    );
    return rows.filter(row => row.account === account && row.date.slice(0, 7) === month)
      .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
  });

  return <section className="ledger-record-card" aria-label="Операции к сверке">
    <h2>Операции к сверке</h2>
    {data.status === "loading" && <p role="status">Загрузка операций…</p>}
    {data.status === "error" && <p role="alert">Не удалось загрузить операции этого счёта.</p>}
    {data.status === "ready" && (data.value.length ? <ul>
      {data.value.map(row => <li className="ledger-record-row" key={row.id}>
        <div><strong>{row.description || "Операция по выписке"}</strong><small>{row.date}</small></div>
        <span className="ledger-badge" data-tone="warning">{money(row.minor, row.currency)}</span>
      </li>)}
    </ul> : <p>За выбранный месяц операций к сверке нет.</p>)}
    <div className="ledger-reconciliation-actions">
      <button type="button" className="ledger-record-primary" onClick={() => navigate("bank")}>К сверке</button>
    </div>
  </section>;
}
