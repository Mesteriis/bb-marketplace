// The text a Waiting-for-you question sends to the agent: the item's title,
// then one line per answered field. Pure; the zone schema's field shape is
// copied here so core/ does not import from zone/.

/** The part of a zone form field that the answer text needs. */
export type ZoneField = {
  id: string;
  label: string;
  type: "single" | "multi" | "text" | "number" | "date" | "list";
};

/**
 * `title`, then `- label: value` for each field in `fields` order that has an
 * answer (a multi value joins with ", "). A missing, null, empty or
 * whitespace-only value is no answer; ids that are not fields are ignored.
 * Returns "" when nothing is answered.
 */
export function zoneAnswerLines(
  title: string,
  fields: readonly ZoneField[],
  values: Readonly<Record<string, string | readonly string[] | null>>,
): string {
  const lines: string[] = [];
  for (const field of fields) {
    const value = Object.hasOwn(values, field.id) ? values[field.id] : undefined;
    const text = (typeof value === "string" ? value.trim() : Array.isArray(value) ? value.map((v) => v.trim()).filter((v) => v !== "").join(", ") : "");
    // A label that already ends in "?" or ":" is not given a second colon.
    if (text !== "") lines.push(/[?:]$/.test(field.label.trimEnd()) ? `- ${field.label.trimEnd()} ${text}` : `- ${field.label}: ${text}`);
  }
  return lines.length === 0 ? "" : [title, ...lines].join("\n");
}

const ZONE_BLOCK = /^zone:(\d+):(.+)$/s;

/** The answer sheet's block for one zone item. */
export function zoneBlockId(viewId: number, itemId: string): string {
  return `zone:${viewId}:${itemId}`;
}

/** The view and item a zone block names; null for any other block. */
export function parseZoneBlock(block: string): { viewId: number; itemId: string } | null {
  const match = ZONE_BLOCK.exec(block);
  return match === null ? null : { viewId: Number(match[1]), itemId: match[2] };
}

/**
 * The zone entries whose answer the owner took out of the draft: none of the
 * entry's lines is a line of `draft` any more. One edited line leaves the
 * entry (its title or another line still reads); entries that are not the
 * zone's are never named.
 */
export function vanishedBlocks(entries: readonly { readonly block: string; readonly text: string }[], draft: string): string[] {
  return entries
    .filter((entry) => parseZoneBlock(entry.block) !== null)
    .filter((entry) => !entryReads(entry, draft))
    .map((entry) => entry.block);
}

/** Whether `entry` still reads in `draft`: its title or one of its lines is a line of the draft (the owner may have edited the rest). */
export function entryReads(entry: { readonly text: string }, draft: string): boolean {
  const present = new Set(draft.split("\n").map((line) => line.trim()));
  return entry.text.split("\n").some((line) => line.trim() !== "" && present.has(line.trim()));
}

/**
 * Where `text` stands in `draft` as whole lines, widened to the line break
 * that set it apart (the ones after it, or before it when it ends the draft):
 * the range to cut to remove it. Null when `text` is not there.
 */
export function removalRange(draft: string, text: string): { from: number; to: number } | null {
  if (text === "") return null;
  for (let from = draft.indexOf(text); from !== -1; from = draft.indexOf(text, from + 1)) {
    let to = from + text.length;
    if ((from > 0 && draft[from - 1] !== "\n") || (to < draft.length && draft[to] !== "\n")) continue;
    if (to === draft.length) {
      while (from > 0 && to - from - text.length < 2 && draft[from - 1] === "\n") from--;
    } else {
      const start = to;
      while (to < draft.length && to - start < 2 && draft[to] === "\n") to++;
    }
    return { from, to };
  }
  return null;
}

/** `draft` without `text` (see `removalRange`); null when `text` is not there. */
export function removeText(draft: string, text: string): string | null {
  const range = removalRange(draft, text);
  return range === null ? null : `${draft.slice(0, range.from)}${draft.slice(range.to)}`;
}
