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
 * The zone entries whose answer the owner took out of the draft: the draft
 * holds no block of it any more (see `readEntries`; `entries` in reply
 * order). Entries that are not the zone's are never named.
 */
export function vanishedBlocks(entries: readonly { readonly block: string; readonly text: string }[], draft: string): string[] {
  const reading = readEntries(entries, draft);
  return entries.filter((entry) => parseZoneBlock(entry.block) !== null && !reading.has(entry)).map((entry) => entry.block);
}

/** An entry as the draft must still show it: a title, then one `- label:` line per answered field. */
type Shape = { readonly title: string; readonly labels: readonly { readonly full: string; readonly prefix: string; readonly rest: number }[] } | { readonly lines: readonly string[] };

function shapeOf(text: string): Shape {
  const lines = text.trim() === "" ? [] : text.trim().split("\n").map((line) => line.trim());
  const labels: { full: string; prefix: string; rest: number }[] = [];
  for (const line of lines.slice(1)) {
    if (line.startsWith("- ")) {
      const end = /[:?]/.exec(line);
      labels.push({ full: line, prefix: end === null ? line : line.slice(0, end.index + 1), rest: 0 });
    } else if (labels.length > 0) labels[labels.length - 1].rest++;
  }
  return lines.length === 0 || lines[0].startsWith("- ") || labels.length === 0 ? { lines: lines.filter((line) => line !== "") } : { title: lines[0], labels };
}

/**
 * Which of `entries` still read in `draft`, matched in the order given (the
 * reply order): an entry reads where the draft holds its block - the title
 * line, then a `- label:` line for each of its labels in order, blank lines
 * allowed between them; the owner may have edited each value after its
 * colon. An entry without labels reads as its whole text, line for line.
 * A stretch of the draft reads at most one entry: each takes the first free
 * stretch that fits, so a title or a line shared with another entry (or
 * typed by the owner) keeps nothing alive. Blocks that stand in the draft
 * word for word are matched first, then blocks with edited values, then the
 * entries without labels, so a looser entry never takes a stricter one's lines.
 */
export function readEntries<E extends { readonly text: string }>(entries: readonly E[], draft: string): Set<E> {
  const lines = draft.split("\n").map((line) => line.trim());
  const taken = lines.map(() => false);
  const titles = new Set(entries.map((entry) => shapeOf(entry.text)).flatMap((shape) => ("title" in shape ? [shape.title] : [])));
  /** The index of the next unclaimed non-blank line from `from` (blank lines skipped) when it `fits`, else -1. */
  const nextLine = (from: number, fits: (line: string) => boolean): number => {
    let at = from;
    while (at < lines.length && lines[at] === "") at++;
    return at < lines.length && !taken[at] && fits(lines[at]) ? at : -1;
  };
  const reading = new Set<E>();
  const shapes = entries.map((entry) => shapeOf(entry.text));
  for (const pass of ["exact", "edited", "lines"] as const) {
    entries.forEach((entry, index) => {
      const shape = shapes[index];
      if (reading.has(entry) || ("lines" in shape) !== (pass === "lines")) return;
      for (let start = 0; start < lines.length; start++) {
        const claimed = "lines" in shape ? matchLines(shape.lines, start) : matchBlock(shape, start, pass === "exact");
        if (claimed === null) continue;
        for (const at of claimed) taken[at] = true;
        reading.add(entry);
        break;
      }
    });
  }
  return reading;

  function matchLines(wanted: readonly string[], start: number): number[] | null {
    if (wanted.length === 0) return null;
    const claimed: number[] = [];
    let from = start;
    for (const line of wanted) {
      const at = nextLine(from, (candidate) => candidate === line);
      if (at === -1 || (claimed.length === 0 && at !== start)) return null;
      claimed.push(at);
      from = at + 1;
    }
    return claimed;
  }

  function matchBlock(shape: Extract<Shape, { title: string }>, start: number, exact: boolean): number[] | null {
    const head = matchLines([shape.title], start);
    if (head === null) return null;
    const claimed = [...head];
    let from = start + 1;
    for (const label of shape.labels) {
      const at = nextLine(from, (candidate) => (exact ? candidate === label.full : candidate.startsWith(label.prefix)));
      if (at === -1) return null;
      claimed.push(at);
      from = at + 1;
      // A value of several lines (paragraphs too): its further lines, up to as many as the entry had, are the value's, not the owner's.
      for (let more = 0; more < label.rest && from < lines.length; more++) {
        const candidate = lines[from];
        if (taken[from] || candidate.startsWith("- ") || titles.has(candidate)) break;
        if (candidate !== "") claimed.push(from);
        from++;
      }
    }
    return claimed;
  }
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
