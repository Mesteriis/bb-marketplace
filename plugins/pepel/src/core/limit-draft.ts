/**
 * Whether an Escape key press belongs to the limit field of the popover:
 * the popover must not close on it, the field cancels the edit itself.
 */

/** Set on the limit input while it is open. */
export const LIMIT_DRAFT_ATTRIBUTE = "data-limit-draft";

/** The part of a DOM element the check needs. */
export interface DraftTarget {
  closest?(selector: string): unknown;
}

/** True when the event target is inside an open limit field. */
export function escapeBelongsToDraft(target: DraftTarget | null): boolean {
  if (target === null || typeof target.closest !== "function") return false;
  return target.closest(`[${LIMIT_DRAFT_ATTRIBUTE}]`) !== null;
}
