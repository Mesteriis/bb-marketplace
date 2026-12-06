import "../../src/ui/theme/theme.css";
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { SettlementsPanel } from "../../src/adapters/bb/finance-screens/settlements.ts";

const listeners = new Set();
const client = {
  getSession: () => window.ledgerSession,
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  call: (method, input) => window.ledgerRpc(method, input),
};
createRoot(document.getElementById("root")).render(h("main", { className: "ledger-theme", style: { padding: "16px" } },
  h(SettlementsPanel, { client, contract: { id: "deal", clientId: "client" }, account: window.ledgerAccount, currency: "EUR" })));
