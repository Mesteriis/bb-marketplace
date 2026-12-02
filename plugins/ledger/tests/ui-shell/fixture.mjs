import { createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { LedgerShell } from "../../src/ui/shell/ledger-shell.ts";

function Fixture() {
  const [section, setSection] = useState("overview");
  return createElement(LedgerShell, {
    section,
    onNavigate: setSection,
    client: "Тестовый клиент",
    period: "Ноябрь 2026",
    description: "Тестовые расчёты за выбранный период.",
    statuses: [{ label: "Ожидает проверки", tone: "warning" }],
    message: section === "history" ? { kind: "error", text: "История недоступна" } : undefined,
    children: createElement("article", null,
      createElement("h2", null, section === "history" ? "События" : "Начисления"),
      createElement("p", null, "СверхдлинныйИдентификатор".repeat(12)),
      createElement("button", { type: "button" }, "Действие экрана"),
    ),
  });
}

createRoot(document.getElementById("root")).render(createElement(Fixture));
