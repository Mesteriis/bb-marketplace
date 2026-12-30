// @vitest-environment jsdom
// P4-02, разбор долга D80 по `ShellLayout` (README планов §2.9, qd-debt.md п. 6): старая и новая версии на общем наборе
// входов дают одну разметку, один порядок обращений к переводчику и одни побочные эффекты.
// p4-02.golden.json записан этим же файлом с `RECORD_GOLDEN=1` из коммита 06691a12d, до разбора.
// 92cdf1522: убран spacer перед выбором проекта. Обновлены только 320 случаев с шапкой и CSS.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import type { ConnectionInfo, PaneStatus } from "../../src/ui/ports.ts";
import { ShellLayout, type LayoutProps } from "../../src/ui/shell/layout.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const GOLDEN = join(process.cwd(), "tests/differential/p4-02.golden.json");
const PANES = ["projects-pane", "board-pane", "right-pane"] as const;

let trace: string[] = [];
const onRetry = () => void trace.push("retry");
const STATUSES: Record<string, PaneStatus> = {
  ready: { kind: "ready" },
  staleReady: { kind: "ready", staleError: { details: "d", onRetry } },
  loading: { kind: "loading" },
  unconnected: { kind: "unconnected" },
  empty: { kind: "empty" },
  staleEmpty: { kind: "empty", staleError: {} },
  error: { kind: "error", details: "E", onRetry },
  bareError: { kind: "error" },
};
const at = new Date("2026-12-19T11:03:00Z");
const CONNECTIONS: Record<string, ConnectionInfo | null> = {
  none: null,
  live: { state: "live", lastConfirmedAt: at },
  stale: { state: "stale", lastConfirmedAt: at },
  lost: { state: "lost", lastConfirmedAt: at },
  lostNever: { state: "lost", lastConfirmedAt: null },
};
const COLLAPSE = [[false, false], [true, false], [false, true], [true, true]] as const;

function props(statuses: readonly [string, string, string], collapse: (typeof COLLAPSE)[number], connection: string, rightMode: "limited" | "host", header: boolean): LayoutProps {
  return {
    t: (key, params) => {
      trace.push(`t:${key}${params === undefined ? "" : JSON.stringify(params)}`);
      return `${key}${params === undefined ? "" : JSON.stringify(params)}`;
    },
    slots: { projects: <input aria-label="p" />, board: <input aria-label="b" />, right: <input aria-label="r" />, ...(header ? { headerEnd: <b>h</b> } : {}) },
    status: { projects: STATUSES[statuses[0]]!, board: STATUSES[statuses[1]]!, right: STATUSES[statuses[2]]! },
    connection: CONNECTIONS[connection]!,
    formatTime: () => { trace.push("formatTime"); return "12:03"; },
    pane: { leftCollapsed: collapse[0], rightCollapsed: collapse[1] },
    rightMode,
    scroll: {
      scrollOf: (key) => { trace.push(`scrollOf:${key}`); return 5; },
      rememberScroll: (key, top) => void trace.push(`remember:${key}:${top}`),
    },
    onToggleLeft: () => void trace.push("toggleLeft"),
    onToggleRight: () => void trace.push("toggleRight"),
  };
}

const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const where = () => {
    const active = document.activeElement as HTMLElement | null;
    const pane = PANES.find((id) => host.querySelector(`[data-testid="${id}"]`)?.contains(active));
    return `${pane ?? "outside"}/${active?.tagName}/${active?.getAttribute("data-part") ?? active?.getAttribute("data-testid") ?? active?.getAttribute("aria-label")}`;
  };
  return { host, root, where, render: (p: LayoutProps) => act(() => root.render(<ShellLayout {...p} />)), done: () => { act(() => root.unmount()); host.remove(); } };
}

/** Markup and call order of one first render (STYLE is compared once, apart). */
function still(...args: Parameters<typeof props>) {
  trace = [];
  const view = mount();
  view.render(props(...args));
  const style = view.host.querySelector("style")!;
  const css = style.textContent;
  style.textContent = "";
  const result = { html: view.host.innerHTML, trace, focus: view.where(), css };
  view.done();
  return result;
}

/** Every user action and transition on one tree: toggles, retry, scroll, F6, status and collapse changes. */
function interactive(collapse: (typeof COLLAPSE)[number], status: string) {
  trace = [];
  const view = mount();
  const base = () => props([status, status, status], collapse, "live", "limited", false);
  view.render(base());
  const log: unknown[] = [];
  for (const button of Array.from(view.host.querySelectorAll("button"))) act(() => button.click());
  for (const id of PANES) {
    const pane = view.host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    pane.scrollTop = 33;
    act(() => { pane.dispatchEvent(new Event("scroll")); });
  }
  for (const id of PANES) {
    for (const shiftKey of [false, true]) {
      act(() => view.host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.focus());
      const event = new KeyboardEvent("keydown", { key: "F6", shiftKey, bubbles: true, cancelable: true });
      act(() => { document.activeElement!.dispatchEvent(event); });
      log.push([view.where(), event.defaultPrevented]);
    }
  }
  act(() => (document.activeElement as HTMLElement).blur());
  for (const shiftKey of [false, true]) {
    const root = view.host.querySelector<HTMLElement>('[data-testid="imperium-root"]')!;
    act(() => { root.dispatchEvent(new KeyboardEvent("keydown", { key: "F6", shiftKey, bubbles: true })); });
    log.push(view.where());
    act(() => (document.activeElement as HTMLElement).blur());
  }
  for (const id of PANES) {
    const input = view.host.querySelector<HTMLInputElement>(`[data-testid="${id}"] input`)!;
    for (const next of ["ready", "empty", "loading", "error", "ready"]) {
      view.render(props(["ready", "ready", "ready"], [false, false], "live", "limited", false));
      act(() => input.focus());
      view.render(props([next, next, next], collapse, "live", "limited", false));
      log.push([next, view.where(), input.isConnected]);
    }
  }
  const result = { log, trace };
  view.done();
  return result;
}

function cases() {
  const out: Record<string, string> = {};
  for (const status of Object.keys(STATUSES))
    for (const collapse of COLLAPSE)
      for (const connection of Object.keys(CONNECTIONS))
        for (const rightMode of ["limited", "host"] as const)
          for (const header of [false, true]) {
            const { css, ...seen } = still([status, status, status], collapse, connection, rightMode, header);
            out[`${status} ${collapse.join()} ${connection} ${rightMode} ${header}`] = sha(seen);
          }
  for (const mixed of [["ready", "empty", "error"], ["loading", "staleReady", "unconnected"], ["staleEmpty", "bareError", "ready"]] as const)
    out[mixed.join()] = sha(still(mixed, COLLAPSE[0], "stale", "limited", false).html);
  for (const collapse of COLLAPSE)
    for (const status of Object.keys(STATUSES)) out[`actions ${collapse.join()} ${status}`] = sha(interactive(collapse, status));
  out.css = sha(still(["ready", "ready", "ready"], COLLAPSE[0], "live", "limited", false).css);
  return out;
}

it("ShellLayout после разбора ведёт себя как до него", { timeout: 120_000 }, () => {
  const seen = cases();
  expect(Object.keys(seen)).toHaveLength(676);
  if (process.env.RECORD_GOLDEN === "1") writeFileSync(GOLDEN, `${JSON.stringify(seen, null, 1)}\n`);
  expect(seen).toStrictEqual(JSON.parse(readFileSync(GOLDEN, "utf8")));
});
