import "../../src/ui/theme/theme.css";
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { ConnectedBooks } from "../../src/adapters/bb/app-shell/books.tsx";

createRoot(document.getElementById("root")).render(h("main", { className: "ledger-theme", style: { padding: "16px" } },
  h(ConnectedBooks, { session: window.ledgerSession, context: {}, setContext() {}, navigate: section => { window.ledgerNavigated = section; },
    call: (method, input) => window.ledgerRpc(method, input) })));
