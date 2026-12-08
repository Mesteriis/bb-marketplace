// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/view/banner.tsx (the ordering helpers and firstLine)
// Which rows the Waiting-for-you banner shows, and in what order. Pure: the
// banner draws what this returns.
import type { Item } from "./schema.js";
import { isQuiet } from "./schema.js";
import { viewFor, type ItemState, type StoredView } from "./store.js";

/** One row of the banner: an item, its view and its state. */
export interface ZoneRow {
  view: StoredView;
  item: Item;
  state: ItemState;
}

/** An item still asks something of the owner: open, or its answer sits in the draft. */
export function isActive(state: ItemState): boolean {
  return state === "open" || state === "staged";
}

/**
 * The rows for thread `threadId`: views newest first, each view's items in the
 * order published with its closing step last; then every done or dismissed row
 * below the active ones. A hidden view, a withdrawn or removed item and a list view's plain
 * row are left out.
 */
export function zoneRows(views: readonly StoredView[], threadId: string): ZoneRow[] {
  const newestFirst = [...views].filter((stored) => stored.hiddenAt === null).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || b.id - a.id);
  const rows = newestFirst.flatMap((original) => {
    const stored = viewFor(original, threadId);
    const items = stored.view.sections.flatMap((section) => section.items);
    const ordered = [...items.filter((item) => !item.closing), ...items.filter((item) => item.closing)];
    return ordered
      .filter((item) => !isQuiet(stored.view, item))
      .map((item): ZoneRow => ({ view: stored, item, state: stored.items[item.id]?.state ?? "open" }))
      .filter((row) => row.state !== "withdrawn" && row.state !== "removed");
  });
  return [...rows.filter((row) => isActive(row.state)), ...rows.filter((row) => !isActive(row.state))];
}

/** One line of plain text from a markdown summary, for a row. */
export function firstLine(markdown: string): string {
  const line = markdown.split("\n").find((l) => l.trim() !== "") ?? "";
  return line
    .replace(/^\s*(?:[-*+]|\d+\.|>)\s*/, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]/g, "")
    .trim();
}

/** The view without the items the owner removed, for the surfaces that list a view's items. */
export function withoutRemoved(stored: StoredView): StoredView {
  const removed = (item: Item) => stored.items[item.id]?.state === "removed";
  if (!stored.view.sections.some((section) => section.items.some(removed))) return stored;
  return { ...stored, view: { ...stored.view, sections: stored.view.sections.map((section) => ({ ...section, items: section.items.filter((item) => !removed(item)) })) } };
}
