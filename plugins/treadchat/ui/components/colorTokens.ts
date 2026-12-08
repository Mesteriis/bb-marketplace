// Theme colours a chart, a 3D view and a shader may name. No React here: the 3D
// module (scripts/vendor-scene3d.mjs) is bundled on its own and takes this file with it.
import { ACCENT } from "../values";

/** Series colors in order: the accent, its quiet counterpart, then the tones. */
export const PALETTE = [
  ACCENT,
  "color-mix(in oklch, var(--muted-foreground) 55%, var(--background))",
  "var(--success)",
  "var(--warning)",
  "var(--destructive)",
  "var(--attention)",
] as const;

/**
 * Theme tokens a scene or shader may name, as CSS colours. The chart series
 * are the Chart component's palette, so a 3D view and a chart beside it agree.
 */
export const COLOR_TOKENS: Readonly<Record<string, string>> = {
  accent: ACCENT,
  text: "var(--foreground)",
  muted: "var(--muted-foreground)",
  faint: "color-mix(in oklch, var(--muted-foreground) 50%, var(--background))",
  border: "var(--border)",
  good: "var(--success)",
  warn: "var(--warning)",
  bad: "var(--destructive)",
  info: ACCENT,
  chart1: PALETTE[0],
  chart2: PALETTE[1],
  chart3: PALETTE[2],
  chart4: PALETTE[3],
  chart5: PALETTE[4],
  chart6: PALETTE[5],
};
