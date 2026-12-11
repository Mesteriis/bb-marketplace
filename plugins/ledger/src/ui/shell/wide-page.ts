// The wide dashboard's frame for a page with neighbours (docs/specs/2026-12-11-ui-wide-dashboard-design.md, S4): the
// page in the centre, the neighbouring sub-pages of its area beside it from 1500 px of the pane and under it below.
// The styles (wide-page.css) come with the screen that uses the frame.
import { createElement as h, Fragment, type ReactNode } from "react";

export function WidePage({ near, children }: { near: ReactNode; children?: ReactNode }) {
  if (!near) return h(Fragment, null, children);
  return h("div", { className: "ledger-wide" },
    h("div", { className: "ledger-wide-centre" }, children),
    h("aside", { className: "ledger-wide-context", "aria-label": "Соседние разделы" }, near));
}
