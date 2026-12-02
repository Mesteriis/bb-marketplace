import { useContext } from "react";
import { LedgerContentHeading } from "../shell/content-heading.ts";
import { createElement as h, type ReactNode } from "react";
import type { ImportJournalEntry, ScreenState } from "./types.ts";

export function Screen({ title, children }: { title?: string; children: ReactNode }) {
  const Heading = useContext(LedgerContentHeading);
  return h("div", { className: "lo-screen" }, title && h(Heading, null, title), children);
}

export function Card({ title, children }: { title: string; children: ReactNode }) {
  return h("section", { className: "lo-card" }, h("h2", null, title), children);
}

export function Empty({ children }: { children: ReactNode }) {
  return h("p", { className: "lo-empty" }, children);
}

export function Row({ title, detail, end }: { title: string; detail?: ReactNode; end?: ReactNode }) {
  return h("div", { className: "lo-row" },
    h("div", null, h("strong", null, title), detail && h("small", null, detail)), end);
}

export function LoadState({ status, empty }: { status: ScreenState<unknown>["status"]; empty: string }) {
  switch (status) {
    case "loading": return h("p", { role: "status" }, "Загрузка…");
    case "empty": return h(Empty, { children: empty });
    case "forbidden": return h("p", { role: "alert", className: "lo-notice" }, "Недостаточно прав.");
    case "error": return h("p", { role: "alert", className: "lo-notice" }, "Не удалось загрузить данные.");
    case "ready": return null;
  }
}

export function Counts({ counts }: { counts: ImportJournalEntry["counts"] }) {
  const values = [
    ["Добавлено", counts.insert],
    ["Пропущено", counts.same + counts.stale],
    ["Изменено", counts.update],
    ["Конфликты", counts.conflict],
  ] as const;
  return h("div", null,
    h("dl", { className: "lo-counts" }, values.map(([label, count]) =>
      h("div", { key: label }, h("dt", null, label), h("dd", null, count)))),
    h("small", null, `Совпало: ${counts.same} · Устарело: ${counts.stale}`));
}
