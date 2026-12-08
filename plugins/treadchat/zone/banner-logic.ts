// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/view/banner.tsx (the ordering helpers and firstLine)
// Which rows the Waiting-for-you banner shows, and in what order. Pure: the
// banner draws what this returns.
import type { Item } from "./schema.js";
import { answersInPlace } from "./question-logic.js";
import { isQuiet, threadElsewhere } from "./schema.js";
import { viewFor, type ItemState, type StoredView } from "./store.js";

/** One row of the banner: an item, its view and its state. */
export interface ZoneRow {
  view: StoredView;
  item: Item;
  state: ItemState;
  /** A blocking question whose wait is active: BB's card in the chat takes the answer. */
  waiting: boolean;
}

/** An item still asks something of the owner: open, or its answer sits in the draft. */
export function isActive(state: ItemState): boolean {
  return state === "open" || state === "staged";
}

/**
 * The rows for thread `threadId`: views newest first, each view's items in the
 * order published with its closing step last; then every done or dismissed row
 * below the active ones. A blocking question that is waited on is left out unless `withWaiting`. A hidden view, a withdrawn or removed item and a list view's plain
 * row are left out.
 */
export function zoneRows(views: readonly StoredView[], threadId: string, options: { withWaiting?: boolean } = {}): ZoneRow[] {
  const newestFirst = [...views].filter((stored) => stored.hiddenAt === null).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || b.id - a.id);
  const rows = newestFirst.flatMap((original) => {
    const stored = viewFor(original, threadId);
    const items = stored.view.sections.flatMap((section) => section.items);
    const ordered = [...items.filter((item) => !item.closing), ...items.filter((item) => item.closing)];
    return ordered
      .filter((item) => !isQuiet(stored.view, item))
      .map((item): ZoneRow => ({ view: stored, item, state: stored.items[item.id]?.state ?? "open", waiting: stored.items[item.id]?.waiting === true }))
      .filter((row) => row.state !== "withdrawn" && row.state !== "removed")
      // The zone leaves out a question BB's card holds; it comes back when the wait ends.
      .filter((row) => options.withWaiting === true || !row.waiting);
  });
  return [...rows.filter((row) => isActive(row.state)), ...rows.filter((row) => !isActive(row.state))];
}

/** The row is a short question the zone above the composer answers in place; anything else is worked in the side panel's full view. */
export function answersInZone(row: ZoneRow, threadId: string): boolean {
  return row.item.question !== undefined && answersInPlace(row.item) && threadElsewhere(row.item, threadId) === null;
}

/** The side panel's feed: everything still unanswered, a blocking question included (flagged), nothing answered. */
export function feedRows(views: readonly StoredView[], threadId: string): ZoneRow[] {
  return zoneRows(views, threadId, { withWaiting: true }).filter((row) => isActive(row.state));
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

/** What a row asks of the owner, for the list's groups. */
export type GroupKind = "question" | "task" | "design" | "answered";

export interface RowGroup {
  kind: GroupKind;
  rows: ZoneRow[];
}

const GROUP_ORDER: readonly GroupKind[] = ["question", "task", "design", "answered"];

/** The row's id among the rows: the view and the item. */
export const rowKey = (row: ZoneRow): string => `${row.view.id}:${row.item.id}`;

/**
 * The rows in the list's groups: questions, tasks, design reviews, then every
 * finished row. Rows keep the order `zoneRows` gave them inside a group; a group
 * with no rows is left out.
 */
export function groupRows(rows: readonly ZoneRow[]): RowGroup[] {
  const kindOf = (row: ZoneRow): GroupKind =>
    !isActive(row.state) ? "answered" : row.item.question !== undefined ? "question" : row.item.variations.length > 0 ? "design" : "task";
  return GROUP_ORDER.map((kind) => ({ kind, rows: rows.filter((row) => kindOf(row) === kind) })).filter((group) => group.rows.length > 0);
}

/** The rows as the list shows them, top to bottom. */
export const listedRows = (groups: readonly RowGroup[]): ZoneRow[] => groups.flatMap((group) => group.rows);

/** A finished row counts as recent for this long. */
const RECENT_MS = 24 * 60 * 60 * 1000;

/**
 * What the zone draws: `hidden` and `header` (folded) draw nothing above the composer; `expanded` has
 * the list and the item below it. `open` is the owner's choice (null: none yet): while something
 * waits the zone is open unless they folded it; with nothing waiting it is folded (`header` when
 * something was answered lately, else `hidden`) and opens only when they ask.
 */
export function tabMode(rows: readonly ZoneRow[], open: boolean | null, nowMs: number): "hidden" | "header" | "expanded" {
  if (rows.some((row) => isActive(row.state))) return open === false ? "header" : "expanded";
  const recent = rows.some((row) => {
    const at = Date.parse(row.view.items[row.item.id]?.result?.at ?? row.view.publishedAt);
    return !Number.isNaN(at) && nowMs - at < RECENT_MS;
  });
  return !recent ? "hidden" : open === true ? "expanded" : "header";
}

/** "2 ответа уйдут вместе с сообщением": what is in the draft for the zone's questions. */
export function answersLine(count: number): string {
  if (count === 0) return "Ответы уйдут вместе с сообщением";
  const one = count % 10 === 1 && count % 100 !== 11;
  const few = count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14);
  return `${count} ${one ? "ответ уйдёт" : few ? "ответа уйдут" : "ответов уйдут"} вместе с сообщением`;
}

/** The row to select once `key`'s row is gone: the one below it, else the one above, else none. */
export function neighborKey(rows: readonly ZoneRow[], key: string): string | null {
  const at = rows.findIndex((row) => rowKey(row) === key);
  const next = rows[at + 1] ?? rows[at - 1];
  return at === -1 || next === undefined ? null : rowKey(next);
}

/** The state an item returns to when the owner takes its removal back. A staged answer is no longer in the draft. */
export function restoreStateOf(state: ItemState): "open" | "done" | "dismissed" {
  return state === "done" || state === "dismissed" ? state : "open";
}
