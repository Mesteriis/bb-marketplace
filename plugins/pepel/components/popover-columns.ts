// Class names shared by the popover's rows: the number columns, the "…" toggle,
// the list's floor height and the touch-target size.
import type { MetricAlert } from "../lib/footer";

/** Touch targets grow to 44px on a phone. */
export const TOUCH = "max-md:pointer-coarse:h-11";

export const ALERT_TEXT: Record<Exclude<MetricAlert, null>, string> = {
  warn: "text-[var(--warning-text)]",
  hot: "text-destructive",
};

/** Right-aligned number columns in the threads list, headed in the section title row. */
export const CPU_COLUMN = "w-10 shrink-0 text-right";
export const MEM_COLUMN = "w-16 shrink-0 text-right";
/** The "…" toggle; 44px wide under a finger. */
export const ACTIONS_COLUMN = "w-8 shrink-0 max-md:pointer-coarse:w-11";
/** Room for three lines (rows or the idle fold), 32px each or 44px under a finger, and the outside-BB line. */
export const LIST_FLOOR = "min-h-30 max-md:pointer-coarse:min-h-39";
