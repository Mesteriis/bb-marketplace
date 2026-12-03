import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
import { QuarterExport } from "../../src/ui/quarter-export/index.tsx";

const scope = { projectId: "autoname", taxpayerId: "taxpayer", year: 2026, quarter: 4 };
const questions = ["Проверить оригинал документа."];
const request = id => ({ ...scope, id, accounts: ["bank"], questions });
const entries = [
  { id: "itq-nov", kind: "invoice", title: "Счёт ITQ за ноябрь", detail: "Работы по двум проектам",
    status: { tone: "pending", label: "Ожидается" } },
  { id: "bank-nov", kind: "supporting", title: "Выписка и компенсация", detail: "Октябрьский платёж и ноябрьский чек",
    status: { tone: "pending", label: "Ожидаются" } },
];

function Stand() {
  const [id, setId] = useState("quarter-new");
  const [access, setAccess] = useState("allowed");
  const [data, setData] = useState({ status: "loading" });
  async function load() {
    setData({ status: "loading" });
    setData({ status: "ready", value: { entries, versions: await window.quarterList(), warnings: ["Сверка ожидает подтверждения."] } });
  }
  async function download(input) {
    const bytes = await window.quarterDownload(input);
    const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)]));
    const link = document.createElement("a");
    link.href = url;
    link.download = input.id + "." + input.format;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const control = (label, run) => h("button", { onClick: run }, label);
  const updateEntry = (id, status) => setData(previous => previous.status !== "ready" ? previous : ({
    ...previous, value: { ...previous.value, entries: previous.value.entries.map(entry => entry.id === id ? { ...entry, status } : entry) },
  }));
  return h("main", null,
    h("nav", null,
      control("Данные", load), control("Другой запрос", () => setId("quarter-changed")),
      control("Счёт выставлен", () => updateEntry("itq-nov", { tone: "ready", label: "Выставлен" })),
      control("Счёт ожидается", () => updateEntry("itq-nov", { tone: "pending", label: "Ожидается" })),
      control("Выписка проверена", () => updateEntry("bank-nov", { tone: "ready", label: "Проверены" })),
      control("Отзыв доступа", () => setAccess("denied")),
      control("Ошибка истории", () => setData({ status: "error", message: "История недоступна." }))),
    h(QuarterExport, { access, data, request: request(id), onIssue: window.quarterIssue, onDownload: download }));
}

createRoot(document.getElementById("root")).render(h(Stand));
