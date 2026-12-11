// The wide dashboard for a screen whose table row holds forms and actions (docs/specs/2026-12-11-ui-wide-dashboard-design.md,
// S3): the row's card is shown once — in the table on a narrow page, in the right column on a wide one — so the script,
// not the style sheet, has to know which. The screen measures its own width: a page that keeps the readable column is
// never wide, whatever the pane.
import { useEffect, useState } from "react";

/** The 1500 px pane of the wide dashboard less the page's two 28 px gutters. */
export const wideOwnWidth = 1444;

export function ownWide(width: number, min = wideOwnWidth): boolean {
  return width >= min;
}

/** `[ref, wide]`: give `ref` to the screen's root; `wide` follows its width. Narrow until measured, and where nothing measures. */
export function useOwnWide(min = wideOwnWidth): [(node: HTMLElement | null) => void, boolean] {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => setWide(ownWide(node.getBoundingClientRect().width, min));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, min]);
  return [setNode, wide];
}
