import { createElement as h } from "react";
import { subSections, type LedgerArea } from "./areas.ts";
import type { LedgerSection } from "./sections.ts";

/** The sections of an area. They are pages with their own addresses, so this is navigation, not a tab list. */
export function SubNav({ area, section, onNavigate }: { area: LedgerArea; section: LedgerSection; onNavigate(section: LedgerSection): void }) {
  const items = subSections(area);
  if (!items.length) return null;
  return h("nav", { "aria-label": "Подразделы", className: "ledger-subnav" },
    items.map(item => h("button", {
      key: item.id, type: "button", "aria-current": item.id === section ? "page" : undefined, onClick: () => onNavigate(item.id),
    }, item.title)),
  );
}
