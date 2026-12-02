import { createElement as h, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { sectionGroups, sectionTitles } from "./sections.ts";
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
          sectionGroups.map(({ title, items }, index) => {
            const groupId = instance + "-group-" + index;
            return h("div", { className: "ledger-nav-group", key: title, role: "group", "aria-labelledby": groupId },
              h("p", { id: groupId }, title),
              items.filter(item => item.id !== "migration").map(({ id, title, symbol }) => h("button", {
                key: id,
                type: "button",
                ref: id === section ? activeSection : undefined,
                "aria-current": id === section ? "page" : undefined,
                onClick: () => {
                  onNavigate(id);
                  setMenuOpen(false);
                  main.current?.focus();
                },
              }, h("span", { "aria-hidden": true }, symbol), title)),
            );
          }),
        ),
      ),
      h("main", {
        id: mainId,
        className: "ledger-main",
        "aria-labelledby": titleId,
        tabIndex: -1,
        ref: main,
      },
        h("div", { className: "ledger-intro" },
          h("h1", { id: titleId }, sectionTitles[section]),
          description && h("p", null, description),
        ),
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
