import { useEffect, useState } from "react";
import { Metrics } from "../kit/metrics.tsx";
import { Notice } from "../kit/notice.tsx";
import { balanceItems, type ClientBalance } from "./model.ts";

/** What the card reads: the balances and the warning while the register waits for a correction. */
export type ClientBalances = { balances: readonly ClientBalance[]; warning: string | null };

/** The client's card in «Клиенты»: what the client owes by the settlements register, per currency. */
export function ClientBalanceCard({ clientId, read }: { clientId: string; read(clientId: string, signal: AbortSignal): Promise<ClientBalances> }) {
  const [state, setState] = useState<{ status: "loading" } | ({ status: "ready" } & ClientBalances) | { status: "error" }>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    read(clientId, controller.signal).then(value => { if (!controller.signal.aborted) setState({ status: "ready", ...value }); },
      () => { if (!controller.signal.aborted) setState({ status: "error" }); });
    return () => controller.abort();
  }, [clientId, read]);
  if (state.status === "loading") return <p role="status">Загрузка взаиморасчётов…</p>;
  if (state.status === "error") return <p role="alert">Взаиморасчёты клиента недоступны.</p>;
  return <>
    <Metrics label="Взаиморасчёты клиента" items={balanceItems(state.balances)} />
    {state.warning && <Notice tone="warning" label="Взаиморасчёты не сверены"><p>{state.warning}</p></Notice>}
  </>;
}
