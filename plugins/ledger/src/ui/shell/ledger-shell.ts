import { createElement as h, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { areaById, areaOf, areas } from "./areas.ts";
import { sectionTitles } from "./sections.ts";
import { areaHeading } from "./page-head.ts";
import { SubNav } from "./sub-nav.ts";
import type { LedgerSection } from "./sections.ts";
import "./ledger-shell.css";

export type { LedgerSection } from "./sections.ts";

export interface LedgerStatus {
  label: string;
  tone?: "neutral" | "success" | "warning" | "error";
}

export interface LedgerShellProps {
  section: LedgerSection;
  onNavigate: (section: LedgerSection) => void;
  client: string;
  period: string;
  description?: string;
  statuses?: readonly LedgerStatus[];
  message?: { kind: "status" | "error"; text: string };
  busy?: boolean;
  children: ReactNode;
}

export function LedgerShell({
  section, onNavigate, client, period, description, statuses, message, busy, children,
}: LedgerShellProps) {
  const instance = useId();
  const navId = instance + "-nav";
  const mainId = instance + "-main";
  const titleId = instance + "-title";
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useRef<HTMLButtonElement>(null);
  const activeSection = useRef<HTMLButtonElement>(null);
  const main = useRef<HTMLElement>(null);

  const area = areaOf(section);
  const open = (next: LedgerSection) => {
    onNavigate(next);
    setMenuOpen(false);
    main.current?.focus();
  };

  useLayoutEffect(() => {
    if (menuOpen) activeSection.current?.focus();
  }, [menuOpen]);

  function handleEscape(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Escape" || !menuOpen || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest("dialog[open]")) return;
    if (!menu.current?.getClientRects().length) return;
    event.preventDefault();
    setMenuOpen(false);
    menu.current.focus();
  }

  return h("div", { className: "ledger-shell", onKeyDown: handleEscape },
    h("a", {
      className: "ledger-skip",
      href: "#" + mainId,
      onClick: event => {
        event.preventDefault();
        setMenuOpen(false);
        main.current?.focus();
      },
    }, "К содержимому"),
    h("div", { className: "ledger-layout" },
      h("header", { className: "ledger-header" },
        h("button", {
          type: "button",
          className: "ledger-menu",
          ref: menu,
          "aria-controls": navId,
          "aria-expanded": menuOpen,
          onClick: () => setMenuOpen(open => !open),
        }, "Меню разделов"),
        h("strong", null, "Макош Расчёты"),
        h("div", { className: "ledger-context" },
          h("span", { className: "ledger-context-value" }, client),
          h("span", { className: "ledger-context-value" }, period),
          statuses?.map(({ label, tone }) => h("span", {
            key: label,
            className: "ledger-badge",
            "data-tone": tone,
          }, label)),
        ),
      ),
      h("aside", { className: "ledger-sidebar", "data-open": menuOpen },
        h("div", { className: "ledger-brand", "aria-hidden": true },
          h("span", { className: "ledger-mark" }, "✦"),
          "Макош Расчёты",
        ),
        h("nav", { id: navId, "aria-label": "Разделы" },
          h("div", { className: "ledger-nav-group" }, areas.map(({ id, title, sections }) => h("button", {
            key: id,
            type: "button",
            ref: id === area ? activeSection : undefined,
            "aria-current": id === area ? "page" : undefined,
            onClick: () => open(sections[0]),
          }, title))),
        ),
      ),
      h("main", {
        id: mainId,
        className: "ledger-main",
        "aria-labelledby": titleId,
        "data-section-title": sectionTitles[section],
        tabIndex: -1,
        ref: main,
      },
        h("div", { className: "ledger-intro" },
          h("h1", { id: titleId }, areaHeading(area, section)),
          description && h("p", null, description),
        ),
        h(SubNav, { area, section, onNavigate: open }),
        h("div", { className: "ledger-announcement", role: "status" },
          message?.kind === "status" && h("p", null, message.text),
        ),
        h("div", { className: "ledger-announcement", role: "alert" },
          message?.kind === "error" && h("p", null, message.text),
        ),
        h("div", { className: "ledger-content", "aria-busy": busy }, children),
      ),
    ),
  );
}
