import { createElement as h, type ReactNode } from "react";
import { areaById, type LedgerArea } from "./areas.ts";

/** The bar above every area: where the owner is, and the one action that is always at hand. */
export function TopBar({ area, action, busy }: {
  area: LedgerArea; action?: ReactNode;
  /** The bar's line of a running request (`TopBarBusy`), drawn by a part that follows the requests itself. */
  busy?: ReactNode;
}) {
  return h("header", { className: "ledger-topbar" },
    busy,
    h("div", { className: "ledger-topbar-row" },
      h("nav", { "aria-label": "Путь", className: "ledger-crumb" },
        h("span", null, "Ledger"),
        h("span", { "aria-hidden": true, className: "ledger-crumb-mark" }, "›"),
        h("strong", { "aria-current": "page" }, areaById(area).title),
      ),
      action ? h("div", { className: "ledger-topbar-actions" }, action) : null,
    ),
  );
}

/**
 * «Обновляется…»: a request takes longer than a glance — a line under the bar, and the words for a screen reader.
 * Always there, so the words are heard appearing; not a `status` among the page's own.
 */
export function TopBarBusy({ busy }: { busy: boolean }) {
  return h("div", { className: "ledger-topbar-busy", "aria-live": "polite", "data-busy": busy || undefined },
    h("p", null, busy ? "Обновляется…" : ""));
}
