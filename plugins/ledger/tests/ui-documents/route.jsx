import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { LedgerAppShell } from "../../src/adapters/bb/app-shell/index.ts";
import { ledgerScreens } from "../../src/adapters/bb/app-shell/screens.tsx";
import { LedgerClientError } from "../../src/adapters/bb/client/index.ts";
import "../../src/ui/theme/theme.css";

const session = { expiresAt: Date.now() + 60_000, scopes: ["archive", "registry"] };
const client = {
  subscribe: () => () => {},
  getSession: () => session,
  getTrustedEntry: () => true,
  isReconnecting: () => false,
  inFlight: { count: () => 0, subscribe: () => () => {} },
  async call(method, input) {
    const { value, error } = await window.ledgerRpc(method, input);
    if (error) throw new LedgerClientError(error);
    return value;
  },
};

function Stand() {
  const [context, setContext] = useState({});
  const screens = useMemo(() => ledgerScreens(client), []);
  return <>
    <label>Контекст стенда <select onChange={event => {
      const id = event.target.value;
      setContext(id ? { client: { id, label: id } } : {});
    }}>
      <option value="">Без клиента</option>
      <option value="worker">Трудовой договор</option>
      <option value="business">Договор autónomo</option>
      <option value="unset">Договор без расчётов</option>
    </select></label>
    <LedgerAppShell client={client} screens={screens}
      navigation={{ section: "documents", context, setContext, navigate: () => {} }} />
  </>;
}

createRoot(document.getElementById("root")).render(<Stand />);
