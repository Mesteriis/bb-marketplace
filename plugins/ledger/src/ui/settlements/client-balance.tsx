import { useEffect, useState } from "react";
import { Metrics } from "../kit/metrics.tsx";
import { balanceItems, type ClientBalance } from "./model.ts";

/** The client's card in «Клиенты»: what the client owes by the settlements register, per currency. */
export function ClientBalanceCard({ clientId, read }: { clientId: string; read(clientId: string, signal: AbortSignal): Promise<readonly ClientBalance[]> }) {
  const [state, setState] = useState<{ status: "loading" } | { status: "ready"; balances: readonly ClientBalance[] } | { status: "error" }>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    read(clientId, controller.signal).then(balances => { if (!controller.signal.aborted) setState({ status: "ready", balances }); },
      () => { if (!controller.signal.aborted) setState({ status: "error" }); });
    return () => controller.abort();
  }, [clientId, read]);
  if (state.status === "loading") return <p role="status">Загрузка взаиморасчётов…</p>;
  if (state.status === "error") return <p role="alert">Взаиморасчёты клиента недоступны.</p>;
  return <Metrics label="Взаиморасчёты клиента" items={balanceItems(state.balances)} />;
}
