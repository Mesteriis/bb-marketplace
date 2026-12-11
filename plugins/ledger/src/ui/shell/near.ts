// A neighbouring sub-page of the area in a short form, for the wide dashboard's right column
// (docs/specs/2026-12-11-ui-wide-dashboard-design.md, S4): its main sum, the lines behind it and the way to open it.
// State-free; the sums are the neighbour's own. The styles (near.css) come with the screen that shows the card.
import { createElement as h } from "react";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };

export interface NearView {
  value: string;
  tone: "success" | "error" | "neutral";
  note: string;
  rows: readonly { label: string; value: string }[];
}

export function NearCard({ title, data, onOpen }: { title: string; data: Resource<NearView>; onOpen(): void }) {
  return h("section", { className: "ledger-near", "aria-label": `Рядом: ${title}` },
    h("header", { className: "ledger-near-head" },
      h("h2", null, title),
      h("button", { type: "button", className: "ledger-near-open", "aria-label": `Открыть: ${title}`, onClick: onOpen }, "Открыть")),
    data.status === "loading" ? h("p", { role: "status", className: "ledger-near-note" }, "Загрузка…")
      : data.status === "error" ? h("p", { role: "alert", className: "ledger-near-problem" }, data.message)
      : [
        h("p", { key: "note", className: "ledger-near-note" }, data.value.note),
        h("strong", { key: "value", className: "ledger-near-value", "data-tone": data.value.tone }, data.value.value),
        data.value.rows.length > 0 && h("dl", { key: "rows", className: "ledger-near-rows" },
          data.value.rows.map(row => h("div", { key: row.label }, h("dt", null, row.label), h("dd", null, row.value)))),
      ]);
}
