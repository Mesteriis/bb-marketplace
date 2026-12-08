import React from "react";
import { createRoot } from "react-dom/client";
import { ConnectedSettings } from "../../src/adapters/bb/app-shell/settings.tsx";
import "../../src/adapters/bb/app-shell/app-shell.css";

const session = { scopes: ["registry", "archive"], expiresAt: Date.now() + 600_000 };
const client = {
  getSession: () => session,
  subscribe: () => () => {},
  call: (method, input) => window.settingsRpc(method, input),
};
createRoot(document.getElementById("root")).render(<ConnectedSettings client={client} />);
