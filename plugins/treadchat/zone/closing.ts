// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/view/closing.ts
// The closing step: the item that comes after all the others, such as a
// review's verdict. Pure, so the banner, the panel, and the server agree on
// what is left and what was done.
import type { Item, View } from "./schema.js";

/**
 * What the closing step needs of a stored view: the view and the state of each
 * item by id. The store's record satisfies it, so this file does not depend on
 * the store.
 */
export interface ClosingSource {
  view: View;
  items: Record<string, { state: "open" | "staged" | "done" | "dismissed" | "withdrawn" | "removed"; result: { label: string } | null }>;
}

export function closingItem(stored: ClosingSource): Item | undefined {
  return stored.view.sections.flatMap((section) => section.items).find((item) => item.closing);
}

/** Every item but the closing step. */
export function stepsBefore(stored: ClosingSource): Item[] {
  return stored.view.sections.flatMap((section) => section.items).filter((item) => !item.closing);
}

/** How many items before the closing step are still open. */
export function openBeforeClosing(stored: ClosingSource): number {
  return stepsBefore(stored).filter((item) => (stored.items[item.id]?.state ?? "open") === "open").length;
}

/**
 * What was done with the items before the closing step, in the order it first
 * happened: "2 Attach as draft comment, 1 Create issue, 1 dismissed".
 */
export function tally(stored: ClosingSource): string {
  const counts = new Map<string, number>();
  for (const item of stepsBefore(stored)) {
    const record = stored.items[item.id];
    const state = record?.state ?? "open";
    // A removed item is out of the zone; it is not part of what was decided.
    if (state === "removed") continue;
    const key = state === "dismissed" ? "dismissed" : state === "open" ? "open" : (record?.result?.label ?? "done");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([label, count]) => `${count} ${label}`).join(", ");
}

/** The closing step's summary or a button's text, with `{tally}` filled in. */
export function fillTally(text: string, stored: ClosingSource): string {
  return text.includes("{tally}") ? text.replaceAll("{tally}", tally(stored)) : text;
}
