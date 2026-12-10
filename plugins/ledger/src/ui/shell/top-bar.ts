import { createElement as h, type ReactNode } from "react";
import { areaById, type LedgerArea } from "./areas.ts";

/** The bar above every area: where the owner is, and the one action that is always at hand. */
export function TopBar({ area, action }: { area: LedgerArea; action?: ReactNode }) {
  return h("header", { className: "ledger-topbar" },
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
