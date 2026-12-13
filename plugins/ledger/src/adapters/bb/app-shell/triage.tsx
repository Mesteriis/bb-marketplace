// «Разбор» of Inbox: the proposed transfers read as a queue (`accounts.transferQueue`), decided through the calls the
// account's card uses, the last decision taken back exactly (`accounts.withdrawDecision`): the pair is a plain proposal
// again, whichever way it was decided.
import { accountsRpcSchemas } from "../../../core/accounts/contract.ts";
import { accountTitle } from "../../../core/accounts/model.ts";
import { Triage } from "../../../ui/triage/index.tsx";
import { takeBackEach } from "../../../ui/triage/model.ts";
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
  // A pair is shown with its accounts' names: until they are read, the screen is loading, not naming accounts by ids.
  const shown = accounts.data.status === "ready" ? queue.data : accounts.data;
  return <Triage queue={shown} accountTitle={id => titles.get(id) ?? "Счёт не найден"} openQueue={() => navigate("inbox")}
    retry={() => { void queue.refresh(); if (accounts.data.status !== "ready") void accounts.refresh(); }}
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
      // Every decision is tried: one taken back elsewhere already (the server's refusal «conflict») is not a failure.
      const result = await takeBackEach(entries, async ({ pair }) => {
        try {
          await call("accounts.withdrawDecision", { from: { account: pair.from.account, id: pair.from.id }, to: { account: pair.to.account, id: pair.to.id },
            ...pair.returned ? { returned: true } : {} });
          return "undone";
        } catch (error) {
          if (error instanceof LedgerClientError && error.code === "conflict") return "gone";
          throw new Error(said(error));
        }
      });
      await queue.refresh();
      return result;
    }} />;
}
