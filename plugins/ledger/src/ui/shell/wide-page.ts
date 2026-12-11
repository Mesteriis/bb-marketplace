// The wide dashboard's frame for a page with neighbours (docs/specs/2026-12-11-ui-wide-dashboard-design.md, S4): the
// page in the centre, the neighbouring sub-pages of its area beside it from 1500 px of the pane and under it below.
// Without neighbours the frame is the centre alone. The styles (wide-page.css) come with the screen that uses the frame.
import { createElement as h, type ReactNode } from "react";

export function WidePage({ near, children }: { near: ReactNode; children?: ReactNode }) {
  // The same frame with neighbours and without: when they come or go (a contract chosen, a right gained) the page keeps
  // its place in the tree and what it holds — an opened card, a tab, a half-filled form (review of W8).
  return h("div", { className: "ledger-wide" },
    h("div", { className: "ledger-wide-centre" }, children),
    near ? h("aside", { className: "ledger-wide-context", "aria-label": "Соседние разделы" }, near) : null);
}
