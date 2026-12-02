import React from "react";
import { createRoot } from "react-dom/client";
import { ConnectedSettings } from "../../src/adapters/bb/app-shell/settings.tsx";
import "../../src/adapters/bb/app-shell/app-shell.css";

const session = { scopes: ["registry"], expiresAt: Date.now() + 60_000 };
const client = {
  getSession: () => session,
  subscribe: () => () => {},
  call: (method, input) => window.settingsRpc(method, input),
};
window.openedClients = [];
createRoot(document.getElementById("root")).render(<ConnectedSettings client={client}
  openClient={(id, name) => window.openedClients.push([id, name])} />);
