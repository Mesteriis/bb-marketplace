// Makosh Composer settings → state the style layer switches on.
// Pure and host-free; values come from the settings store and are untrusted.

/** Part id → label and description shown in the plugin settings. */
export const PARTS = {
  shelf: { label: "Context shelf", description: "One shelf for the cards above the input: one frame, rows split by hairlines, same row height, animated expand." },
  actions: { label: "Action row", description: "Quieter action row: even spacing and 8px radii for the controls, hover and open states." },
  menu: { label: "Tools menu", description: "The “…” menu as a regular dropdown: icon, label, hint, groups, 270px wide." },
  footer: { label: "Bottom line", description: "Project, environment, branch, mode and context in a quieter 12.5px line." },
  motion: { label: "Animations", description: "Shelf expand and menu open/close. Reduced-motion users get fades only." },
} as const;

export type PartId = keyof typeof PARTS;

export interface RootState {
  /** Master switch: when false the root flag is removed and no rule applies. */
  enabled: boolean;
  /** Parts turned off, in declared order. */
  off: PartId[];
}

export function rootState(values: Record<string, unknown>): RootState {
  return {
    enabled: values.enabled !== false,
    off: (Object.keys(PARTS) as PartId[]).filter((part) => values[part] === false),
  };
}

/** The answer speed figure in the bottom line. Not a style part: it works with the layer off. */
export function speedEnabled(values: Record<string, unknown>): boolean {
  return values.speed !== false;
}
