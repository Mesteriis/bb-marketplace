// Mounting the indicator into BB's sidebar footer and measuring the room it
// has there: the footer slot, closing the phone drawer, and the text box.
import { useEffect, useState } from "react";
import { usePortalScopeProps } from "../lib/portal-scope";

/** The first sidebar footer menu that is laid out (the desktop sidebar or the open drawer). */
function visibleFooterMenu(): HTMLElement | null {
  const footers = Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar="footer"]'));
  const footer = footers.find((element) => element.getClientRects().length > 0) ?? footers[0] ?? null;
  return footer?.querySelector<HTMLElement>(':scope > [data-sidebar="menu"]') ?? null;
}

/**
 * One <li> kept in the footer's menu row for as long as the overlay is
 * mounted. Removed, and its observer and frame cancelled, on unmount.
 */
export function useFooterSlot(): HTMLLIElement | null {
  const scope = usePortalScopeProps();
  const [slot, setSlot] = useState<HTMLLIElement | null>(null);
  const pluginId = scope["data-bb-plugin"];
  useEffect(() => {
    const item = document.createElement("li");
    item.setAttribute("data-sidebar", "menu-item");
    item.setAttribute("data-hotspot-footer", "");
    item.setAttribute("data-bb-plugin-root", "");
    if (pluginId !== undefined) item.setAttribute("data-bb-plugin", pluginId);
    // Basis 0: the readout takes the row's spare width and truncates, and
    // never makes BB's wrapping footer row spill onto a second line.
    item.style.flex = "1 1 0%";
    item.style.minWidth = "0";
    // Watch the footer's subtree and its parent's direct children. In the
    // list layout the parent also contains the live thread list, whose row
    // updates don't affect the slot. While the footer is missing, watch the
    // whole body. A slow check covers sidebar replacement and drawer changes.
    let frame = 0;
    let watched: Node | null = null;
    let watchedFooter: HTMLElement | null = null;
    const observer = new MutationObserver(() => {
      if (frame === 0) frame = requestAnimationFrame(ensure);
    });
    function ensure() {
      frame = 0;
      if (!item.isConnected || item.getClientRects().length === 0) {
        const menu = visibleFooterMenu();
        if (menu !== null && item.parentElement !== menu) menu.appendChild(item);
      }
      const footer = item.isConnected ? item.closest<HTMLElement>('[data-sidebar="footer"]') : null;
      const target = footer?.parentElement ?? document.body;
      if (target !== watched || footer !== watchedFooter) {
        observer.disconnect();
        observer.observe(target, { childList: true, subtree: footer === null });
        if (footer !== null) observer.observe(footer, { childList: true, subtree: true });
        watched = target;
        watchedFooter = footer;
      }
    }
    ensure();
    const check = window.setInterval(() => {
      if (!item.isConnected || item.getClientRects().length === 0 || watched?.isConnected === false) ensure();
    }, 2_000);
    setSlot(item);
    return () => {
      observer.disconnect();
      window.clearInterval(check);
      if (frame !== 0) cancelAnimationFrame(frame);
      item.remove();
      setSlot(null);
    };
  }, [pluginId]);
  return slot;
}

/**
 * On a phone the footer lives in BB's sidebar drawer, which stays open when a
 * plugin navigates. Close it with BB's own sidebar toggle, and only when the
 * indicator really sits in an open drawer.
 */
export function closeSidebarDrawer(from: Element) {
  if (from.closest('[data-sidebar="panel"][role="dialog"][data-state="open"]') === null) return;
  const toggle = Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-label^="Toggle sidebar"]')).find(
    (button) => button.getClientRects().length > 0,
  );
  toggle?.click();
}

/** The flame, its gap and a little slack, in px, beside the measured text. */
export const ICON_AND_GAP = 14 + 4 + 1;
/** The stacked metrics' size, whatever size the footer around them uses (the phone drawer's is 14px). */
export const STACK_PX = 11;

let measureContext: CanvasRenderingContext2D | null = null;
export function textWidth(text: string, font: string): number {
  measureContext ??= document.createElement("canvas").getContext("2d");
  if (measureContext === null) return text.length * 7;
  measureContext.font = font;
  return measureContext.measureText(text).width;
}

interface TextBox {
  /** Pixels left for text beside the flame. */
  width: number;
  /** CSS fonts for the one-line readout and the stacked metrics. */
  line: string;
  stack: string;
}

/** The text width the button leaves beside the flame, and the fonts it draws in. */
export function useTextBox(element: HTMLElement | null): TextBox | null {
  const [box, setBox] = useState<TextBox | null>(null);
  useEffect(() => {
    if (element === null) return;
    const update = () => {
      const style = getComputedStyle(element);
      const padding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
      const width = element.clientWidth - padding - ICON_AND_GAP;
      // Measured at medium weight, the way a flagged number is drawn.
      const line = `500 ${style.fontSize} ${style.fontFamily}`;
      const stack = `500 ${STACK_PX}px ${style.fontFamily}`;
      setBox((previous) =>
        previous?.width === width && previous.line === line && previous.stack === stack ? previous : { width, line, stack },
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    update();
    return () => observer.disconnect();
  }, [element]);
  return box;
}
