import { experimental_PluginRpcCallError } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { createLedgerClient } from "../../src/adapters/bb/client/index.ts";
import { LedgerOperationScreen } from "../../src/adapters/bb/operation-screens/index.ts";

const client = createLedgerClient({
  pluginId: "makosh-ledger", origin: location.origin,
  rpc: {
    async call(method, input) {
      const response = await fetch("/rpc", { method: "POST", body: JSON.stringify({ method, input }) });
      const result = await response.json();
      if (!response.ok) throw new experimental_PluginRpcCallError(result);
      return result;
    },
  },
});

function Route() {
  const [screen, setScreen] = useState("expenses");
  return <>
    <button onClick={() => void client.unlock("A".repeat(43))}>Открыть сеанс</button>
    <button onClick={() => void client.logout()}>Закрыть сеанс</button>
    <button onClick={() => setScreen("documents")}>Документы</button>
    <button onClick={() => setScreen("mactower")}>Перенос</button>
    <button onClick={() => setScreen("import-journal")}>Журнал</button>
    <button onClick={() => setScreen("bank")}>Сверка</button>
    <LedgerOperationScreen client={client} screen={screen} projectIds={["demo-project"]} month="2026-10"
      ledger={{ projects: [{ id: "demo-project", name: "Демо" }], clients: [{ id: "demo-client", name: "Учебный клиент" }],
        generalAllowed: true, defaultClientId: "demo-client", initialTab: "demo-project", today: "2026-11-02" }}
      bankAccounts={["bank-demo"]} invoiceKeys={[{ archive: "demo", year: 2026, number: 5 }]} />
  </>;
}

createRoot(document.getElementById("root")).render(<Route />);
