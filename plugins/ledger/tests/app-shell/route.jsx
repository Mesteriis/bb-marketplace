import { useState, useSyncExternalStore } from "react";
import { z } from "zod";
import { createRoot } from "react-dom/client";
import { experimental_PluginRpcCallError } from "@get-bb/plugin-sdk/app";
import { createLedgerClient } from "../../src/adapters/bb/client/index.ts";
import { ledgerScreens } from "../../src/adapters/bb/app-shell/screens.tsx";
import { LedgerAppShell } from "../../src/adapters/bb/app-shell/index.ts";
// app.tsx loads the theme after the screens; the stand follows it so light and dark resolve as in BB.
import "../../src/ui/theme/theme.css";

const client = createLedgerClient({
  pluginId: "makosh-ledger", origin: location.origin,
  rpc: {
    async call(method, input) {
      // BB validates JSON values before fetch. JSON.stringify alone drops undefined object fields.
      const json = z.json().safeParse(input);
      if (!json.success) {
        throw new experimental_PluginRpcCallError({ code: "invalid_input", message: json.error.message });
      }
      const response = await fetch("/rpc", {
        method: "POST", body: JSON.stringify({ method, input }),
      });
      if (!response.ok) {
        // BB forwards the plugin's refusal code and message.
        const { code, message } = await response.json();
        throw new experimental_PluginRpcCallError({ code, message: message ?? "Запрос отклонён" });
      }
      return response.json();
    },
  },
});

function Overview({ context, setContext, navigate, session }) {
  return <>
    <p>{context.client?.label ?? "Контекст не выбран"}</p>
    <p>{session.scopes.includes("registry") ? "Есть доступ к реестру" : "Реестр недоступен"}</p>
    <button onClick={() => setContext({ client: { id: "client", label: "Клиент 101" },
      period: { id: "2026-10", label: "Октябрь 2026" } })}>Выбрать контекст</button>
    <button onClick={() => navigate("clients")}>Открыть клиентов</button>
  </>;
}

function History({ context }) {
  return <p>{context.client?.id} · {context.period?.id}</p>;
}

function Route() {
  const session = useSyncExternalStore(client.subscribe, client.getSession);
  const [work, setWork] = useState();
  if (!work && session) {
    setWork({ session, runningTimer: { id: "synthetic-timer", startedAt: "2026-10-12T10:00:00Z" } });
  }
  return <LedgerAppShell client={client} work={work} screens={{ ...ledgerScreens(client), overview: Overview, history: History }} />;
}

createRoot(document.getElementById("root")).render(location.pathname === "/connected"
  ? <LedgerAppShell client={client} screens={ledgerScreens(client)} />
  : <Route />);
