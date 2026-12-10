import { createElement as h, type ReactNode } from "react";
import { areaById, type LedgerArea } from "./areas.ts";

/** The area's title and its one-line subtitle; the page's actions sit beside them. */
export function PageHead({ titleId, area, actions }: { titleId: string; area: LedgerArea; actions?: ReactNode }) {
  const { title, subtitle } = areaById(area);
  return h("header", { className: "ledger-page-head" },
    h("div", { className: "ledger-page-head-text" }, h("h1", { id: titleId }, title), h("p", null, subtitle)),
    actions,
  );
}
