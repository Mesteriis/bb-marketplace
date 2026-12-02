import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ImportJournalScreen, MacTowerImportScreen, OverviewScreen } from "../../src/ui/overview-import/index.ts";
import "../../src/ui/overview-import/overview-import.css";

const counts = { insert: 3, update: 2, same: 4, stale: 1, conflict: 0 };
const totals = {
  invoices: [{ period: "2030-02", currency: "EUR", count: 2, minor: "900719925474099312" }],
  worklogs: [{ period: "2030-02", connection: "old-jira", count: 2, seconds: "3661" }],
};
const summary = { ...totals, matched: totals, counts, token: "a".repeat(64), differences: [] };
const calls = [];
window.importTestCalls = calls;
let releasePreview;

function App() {
  const [route, setRoute] = useState("overview");
  const [revision, setRevision] = useState(1);
  const [status, setStatus] = useState("ready");
  const [scenario, setScenario] = useState("ok");
  const overview = {
    period: { label: "Февраль 2030", status: "Период открыт" },
    metrics: [{ label: "Оплаты", value: "0 €" }],
    tasks: [
      { id: "migration", title: "Пропущен документ", detail: "Февраль 2030", status: "Требует проверки", completed: false },
      { id: "closed-1", title: "Сверка за январь", detail: "Январь 2030", status: "Готово", completed: true },
    ],
    history: [{ id: "close-1", title: "Закрытие января", detail: "Подтверждено" }],
  };
  return <>
    <nav>
      {["overview", "migration", "history"].map(item => <button key={item} onClick={() => setRoute(item)}>{item}</button>)}
      <button onClick={() => setRevision(revision + 1)}>Новая версия</button>
      <button onClick={() => releasePreview?.()}>Завершить предпросмотр</button>
      {["loading", "forbidden", "empty", "error", "ready"].map(item => <button key={item} onClick={() => setStatus(item)}>Статус: {item}</button>)}
      {["ok", "conflict", "stale", "error", "delayed"].map(item => <button key={item} onClick={() => setScenario(item)}>{item}</button>)}
    </nav>
    <main>
      {route === "overview" && <OverviewScreen
        state={status === "ready" ? { status, data: overview } : { status }}
        openTask={id => { calls.push(["openTask", id]); setRoute(id); }}
        openHistory={() => setRoute("history")}
      />}
      {route === "migration" && <MacTowerImportScreen
        state={status === "ready" ? { status, data: {
          revision: String(revision), source: { id: "test-source", label: "Тестовый снимок", connections: ["old-jira"] },
          mapping: { archive: "test-archive", connections: { "old-jira": "test-jira" } },
        } } : { status }}
        preview={async input => {
          calls.push(["preview", input]);
          if (scenario === "delayed") await new Promise(resolve => { releasePreview = resolve; });
          if (scenario === "error") throw Error("/secret/never-render");
          return { ok: true, data: scenario === "conflict" ? {
            ...summary, counts: { ...counts, conflict: 1 },
            differences: [{ key: ["worklog", "test-jira", "111"], action: "conflict" }],
          } : summary };
        }}
        apply={async input => {
          calls.push(["apply", input]);
          return scenario === "stale" ? { ok: false, code: "stale" } : { ok: true, data: summary };
        }}
      />}
      {route === "history" && <ImportJournalScreen state={status === "ready" ? {
        status, data: [{ token: summary.token, appliedAt: "2030-02-01T10:00:00.000Z", counts }],
      } : { status }} />}
    </main>
  </>;
}

createRoot(document.getElementById("root")).render(<App />);
