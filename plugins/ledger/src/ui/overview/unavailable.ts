// «Обзор» for a session without the archive right: the summary of the owner's money is not for it. It lands here at the
// start, so it is told where its own data is — the contract's month.
import { createElement as h } from "react";

export function SummaryUnavailable({ onMonth }: { onMonth?(): void }) {
  return h("div", { className: "ledger-summary-unavailable" },
    h("p", { role: "status" }, "Сводка денег доступна с правом на архив."),
    onMonth && h("button", { type: "button", className: "ledger-text-link", onClick: onMonth }, "Открыть «Месяц договора»"));
}
