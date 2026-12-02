import { useState } from "react";
import { createRoot } from "react-dom/client";
import { LedgerWorkScreen } from "../../src/adapters/bb/work-screen/index.tsx";

function Route() {
  const [sessionId, setSession] = useState("first");
  const [screen, setScreen] = useState("contracts");
  const [registry, setRegistry] = useState(true);
  const [, rerender] = useState(0);
  const writable = sessionId === "first";
  return <>
    <button onClick={() => setSession("second")}>Сменить сеанс</button>
    <button onClick={() => setScreen("clients")}>Маршрут клиентов</button>
    <button onClick={() => setScreen("contracts")}>Маршрут договоров</button>
    <button onClick={() => setScreen("time")}>Маршрут времени</button>
    <button onClick={() => setRegistry(false)}>Отозвать доступ к реестру</button>
    <button onClick={() => rerender(previous => previous + 1)}>Обновить оболочку</button>
    <LedgerWorkScreen screen={screen} sessionId={sessionId}
      rights={{ registry, registryEdit: registry && writable, signedFiles: registry && writable,
        time: true, timeEdit: writable }}
      rpc={async (method, input, signal) => {
        const response = await fetch("/rpc", {
          method: "POST", body: JSON.stringify({ sessionId, method, input }), signal,
        });
        if (!response.ok) throw new Error("Запрос отклонён");
        return response.json();
      }} />
  </>;
}

createRoot(document.getElementById("root")).render(<Route />);
