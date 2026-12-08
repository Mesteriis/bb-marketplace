// What makes two versions of an item the same question: its title, its form
// and its buttons. A summary, badges, details, a draft or a meter are only how
// the item looks, so an agent that refreshes them keeps the owner's answer.
// Pure, so the store and the banner agree on it.
import type { Item } from "./schema.js";

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, inner]) => inner !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, inner]) => `${JSON.stringify(key)}:${stable(inner)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** A short, stable hash of `{ title, question, actions }` of a parsed item. */
export function itemFingerprint(item: Pick<Item, "title" | "question" | "actions">): string {
  const text = stable({ title: item.title, question: item.question ?? null, actions: item.actions });
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) hash = ((hash * 33) ^ text.charCodeAt(index)) >>> 0;
  return `${hash.toString(36)}${text.length.toString(36)}`;
}

/** Where a staged answer's selection (the JSON of its field values) keeps the fingerprint it was staged against. */
export const SELECTION_FINGERPRINT = "__fingerprint";

/** The selection of a staged answer: its field values and the fingerprint of the item they answer. */
export function selectionFor(values: object, item: Pick<Item, "title" | "question" | "actions">): string {
  return JSON.stringify({ ...values, [SELECTION_FINGERPRINT]: itemFingerprint(item) });
}

/** The fingerprint a staged selection was written against; null for one written without it. */
export function selectionFingerprint(selection: unknown): string | null {
  if (typeof selection !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(selection);
    const value = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>)[SELECTION_FINGERPRINT] : undefined;
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}
