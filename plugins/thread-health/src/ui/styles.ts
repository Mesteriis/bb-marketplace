// Class recipes of the banner and the Info section. Colors, radii and type come
// from the host theme's tokens only, so the UI follows the light and the dark
// theme. Text wraps anywhere: a path or a reason never widens the container.

/** Visible keyboard focus, the same on every control. */
export const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const DISABLED = "disabled:pointer-events-none disabled:opacity-50";

/** A bordered button, at least 40 px tall. */
export const BUTTON = `inline-flex min-h-10 items-center justify-center rounded-md border border-border px-3 text-sm text-foreground transition-colors hover:bg-accent hover:text-accent-foreground ${FOCUS} ${DISABLED}`;

/** The main action of a block. */
export const BUTTON_PRIMARY = `inline-flex min-h-10 items-center justify-center rounded-md bg-primary px-3 text-sm text-primary-foreground transition-colors hover:opacity-90 ${FOCUS} ${DISABLED}`;

/** A quiet button: no border until hovered. */
export const BUTTON_QUIET = `inline-flex min-h-10 items-center justify-center rounded-md px-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground ${FOCUS} ${DISABLED}`;

export const WRAP = "[overflow-wrap:anywhere]";
export const ACTIONS = "flex flex-wrap items-center gap-2";
export const TABLE = `w-full table-fixed border-collapse text-left text-xs ${WRAP}`;
export const TH = "py-1 pr-2 font-medium text-muted-foreground";
export const TD = "py-1 pr-2 align-top text-foreground";
export const ERROR_TEXT = `text-sm text-destructive ${WRAP}`;

/** A sign's state next to its text: a modest accent, the word carries the meaning. */
export const STATE_TEXT: Record<"ok" | "warn" | "critical" | "unknown", string> = {
  ok: "text-muted-foreground",
  warn: "font-medium text-foreground",
  critical: "font-medium text-destructive",
  unknown: "text-muted-foreground",
};

/** A link-styled button inside a sentence. */
export const LINK_BUTTON = `inline cursor-pointer rounded-sm p-0 text-left text-foreground underline underline-offset-2 hover:opacity-80 ${FOCUS}`;
