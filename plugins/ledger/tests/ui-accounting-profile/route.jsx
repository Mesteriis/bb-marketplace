import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AccountingProfile } from "../../src/ui/work/accounting-profile/index.tsx";
import { Card } from "../../src/ui/work/primitives.tsx";
import "../../src/ui/work/work.css";

async function call(method, input) {
  const { value, error } = await window.registry(method, input);
  if (error) throw error;
  window.dispatchEvent(new CustomEvent(method, { detail: input.contractId }));
  return value;
}

const lookup = input => call("settlementForContract", input);
const save = input => call("setSettlement", input);
const [clients, contracts] = await Promise.all(
  ["client", "contract"].map(kind => call("list", { kind }).then(page => page.items)),
);

function Stand() {
  const [clientId, setClientId] = useState("");
  const client = clients.find(item => item.id === clientId);
  return <main className="ledger-work">
    <label>Клиент
      <select value={clientId} onChange={event => setClientId(event.target.value)}>
        <option value="">Выберите клиента</option>
        {clients.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </label>
    {client && <Card title={client.name}>
      <AccountingProfile clientId={client.id} contracts={contracts} settlementForContract={lookup}
        setSettlement={new URLSearchParams(location.search).has("readonly") ? undefined : save} />
    </Card>}
  </main>;
}

createRoot(document.getElementById("root")).render(<Stand />);
