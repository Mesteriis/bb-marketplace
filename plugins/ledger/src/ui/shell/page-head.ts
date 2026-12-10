import { createElement as h, type ReactNode } from "react";
import { areaById, type LedgerArea } from "./areas.ts";
import { sectionTitles, type LedgerSection } from "./sections.ts";

/** The heading of a page: the area's title, and for a screen reader the section's own name after it, so the
 * sub-sections of one area do not all read alike. The eye finds the section in the sub-navigation. */
export function areaHeading(area: LedgerArea, section: LedgerSection): ReactNode[] {
  const { title } = areaById(area);
  const own = sectionTitles[section];
  return own === title ? [title] : [title, h("span", { key: "section", className: "ledger-visually-hidden" }, ` — ${own}`)];
}

/** The area's title and its one-line subtitle; the page's actions sit beside them. */
export function PageHead({ titleId, area, section, actions }: { titleId: string; area: LedgerArea; section: LedgerSection; actions?: ReactNode }) {
  return h("header", { className: "ledger-page-head" },
    h("div", { className: "ledger-page-head-text" }, h("h1", { id: titleId }, areaHeading(area, section)), h("p", null, areaById(area).subtitle)),
    actions,
  );
}
