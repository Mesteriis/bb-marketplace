// «Разбор» of Inbox: the proposed transfers read as a queue (`accounts.transferQueue`), decided through the calls the
// account's card uses, the last decision taken back (`accounts.returnTransfer`, `accounts.withdrawRejection`).
import { accountsRpcSchemas } from "../../../core/accounts/contract.ts";
import { accountTitle } from "../../../core/accounts/model.ts";
import { Triage } from "../../../ui/triage/index.tsx";
import { Notice } from "../../../ui/kit/notice.tsx";
import { LedgerClientError } from "../client/index.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

const said = (error: unknown) => error instanceof LedgerClientError || error instanceof Error ? error.message : "Запрос не выполнен.";

export function ConnectedTriage({ call, session, navigate }: LedgerScreenProps) {
  const archive = session.scopes.includes("archive");
  const queue = useFinanceData(async () => archive ? accountsRpcSchemas["accounts.transferQueue"].output.parse(await call("accounts.transferQueue", {})).pairs : []);
  const accounts = useFinanceData(async () => archive ? accountsRpcSchemas["accounts.list"].output.parse(await call("accounts.list", {})).accounts : []);
  if (!archive) return <Notice tone="warning">Разбор переводов доступен с правом на архив.</Notice>;
  const titles = new Map(accounts.data.status === "ready" ? accounts.data.value.map(account => [account.id, accountTitle(account)]) : []);
  return <Triage queue={queue.data} accountTitle={id => titles.get(id) ?? id} retry={() => void queue.refresh()} openQueue={() => navigate("inbox")}
    decide={async steps => {
      let done = 0;
      let problem: string | undefined;
      for (const { pair, decision } of steps) {
        const key = { from: { account: pair.from.account, id: pair.from.id }, to: { account: pair.to.account, id: pair.to.id } };
        try {
          await call(decision === "confirmed" ? "accounts.confirmTransfer" : "accounts.rejectTransfer", key);
          done++;
        } catch (error) {
          // The rest is left as it is: what was decided stands, what was not is still in the queue.
          problem = `${steps.length > 1 ? `Решено ${String(done)} из ${String(steps.length)}. ` : ""}${said(error)}`;
          break;
        }
      }
      await queue.refresh();
      return { done, ...problem ? { problem } : {} };
    }}
    takeBack={async entries => {
      try {
        for (const { pair, decision } of entries) {
          const key = { from: { account: pair.from.account, id: pair.from.id }, to: { account: pair.to.account, id: pair.to.id } };
          await call(decision === "confirmed" ? "accounts.returnTransfer" : "accounts.withdrawRejection", key);
        }
      } finally {
        await queue.refresh();
      }
    }} />;
}
