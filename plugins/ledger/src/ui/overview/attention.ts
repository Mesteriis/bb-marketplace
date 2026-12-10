// The card «Требует внимания» of «Обзор» (stage B): a button a row; state-free, the adapter opens the row's place.
import { createElement as h } from "react";
import { attentionRows, tasksText, type AttentionId, type AttentionSource } from "./attention-model.ts";

export function Attention({ sources, onOpen }: { sources: readonly AttentionSource[]; onOpen(id: AttentionId): void }) {
  const { rows, total, loading } = attentionRows(sources);
  return h("section", { className: "ledger-summary-card ledger-attention", "aria-label": "Требует внимания" },
    h("header", { className: "ledger-summary-card-head" },
      h("div", null, h("h2", null, "Требует внимания"), h("p", { className: "ledger-summary-muted" }, "Что ждёт вашего решения")),
      total > 0 && h("span", { className: "ledger-badge" }, tasksText(total))),
    rows.length > 0 && h("ul", { className: "ledger-attention-rows" }, rows.map(row => h("li", { key: row.id },
      h("button", { type: "button", className: "ledger-attention-row", "data-failed": row.failed || undefined,
        "aria-label": row.count === null ? `${row.title}: не удалось прочитать` : `${row.title}: ${row.count}`, onClick: () => onOpen(row.id) },
        h("span", { className: "ledger-attention-text" }, h("strong", null, row.title), h("span", { className: "ledger-summary-muted" }, row.detail)),
        row.count !== null && h("span", { className: "ledger-attention-count" }, String(row.count)),
        h("span", { className: "ledger-attention-chevron", "aria-hidden": true }, "›"))))),
    loading ? h("p", { role: "status", className: "ledger-summary-muted" }, "Загрузка…")
      : rows.length === 0 && h("p", { className: "ledger-summary-muted" }, "Всё разобрано."));
}
