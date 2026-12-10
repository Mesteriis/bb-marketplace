// The card «Счета и поступления» of «Обзор» (stage B): two figures and the latest invoices as a table. State-free.
import { createElement as h } from "react";
import type { InvoiceRow } from "./invoices-model.ts";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
export interface InvoicesData { rows: readonly InvoiceRow[]; received: { label: string; value: string; other: string }; expected: string }

export function InvoicesCard({ data, onAll }: { data: Resource<InvoicesData>; onAll(): void }) {
  return h("section", { className: "ledger-summary-card ledger-invoices-card", "aria-label": "Счета и поступления" },
    h("header", { className: "ledger-summary-card-head" },
      h("div", null, h("h2", null, "Счета и поступления"), h("p", { className: "ledger-summary-muted" }, "Последние документы")),
      h("button", { type: "button", className: "ledger-text-link", onClick: onAll }, "Все счета")),
    data.status === "loading" ? h("p", { role: "status", className: "ledger-summary-muted" }, "Загрузка счетов…")
      : data.status === "error" ? h("p", { role: "alert", className: "ledger-summary-problem" }, data.message)
      : [
        h("dl", { key: "figures", className: "ledger-invoices-figures" },
          h("div", null, h("dt", null, data.value.received.label), h("dd", { "data-tone": "success" }, data.value.received.value),
            data.value.received.other && h("p", { className: "ledger-summary-muted" }, data.value.received.other)),
          h("div", null, h("dt", null, "Ожидается"), h("dd", null, data.value.expected))),
        data.value.rows.length
          ? h("div", { key: "table", className: "ledger-invoices-scroll" }, h("table", { className: "ledger-invoices-table" },
            h("caption", { className: "ledger-visually-hidden" }, "Последние счета"),
            h("thead", null, h("tr", null, ["Клиент / счёт", "Дата", "Состояние", "Сумма"].map(title => h("th", { key: title, scope: "col" }, title)))),
            h("tbody", null, data.value.rows.map(row => h("tr", { key: row.id },
              h("th", { scope: "row" }, h("strong", null, row.title), h("span", { className: "ledger-summary-muted" }, row.reference)),
              h("td", null, row.day),
              h("td", null, h("span", { className: "ledger-badge", "data-tone": row.state.tone === "neutral" ? undefined : row.state.tone }, row.state.text)),
              h("td", { className: "ledger-invoices-sum" }, row.sum))))))
          : h("p", { key: "empty", className: "ledger-summary-muted" }, "Счетов пока нет."),
      ]);
}
