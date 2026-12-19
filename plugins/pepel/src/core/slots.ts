/**
 * Places under the subthread limit: which running subthread holds which, how many
 * are free, and how the limit sits between the rule's bounds. Pure; the
 * popover and the footer pill draw from it.
 */

export interface SlotThread {
  threadId: string;
  title: string | null;
  /** Places the thread takes; 1 when absent. */
  weight?: 1 | 2;
}

export interface SlotRow {
  /** 1-based place; for a heavy row, the first of its two. */
  slot: number;
  /** A heavy row only: its second place. */
  lastSlot?: number;
  /** A heavy row only: it keeps a whole core busy and takes two places. */
  weight?: 2;
  threadId: string;
  title: string | null;
  /** Still running although the limit is now lower than its last place. */
  over: boolean;
}

export interface Slots {
  rows: SlotRow[];
  /** Places taken: the sum of the rows' weights. */
  occupied: number;
  /** Places under the limit nobody holds. */
  free: number;
  /** Free places drawn as rows; the rest are only counted. */
  freeShown: number;
  freeHidden: number;
  /** Threads running above the limit. */
  over: number;
}

/** Free places drawn before the list says "+N more". */
const FREE_ROWS = 2;

/** `limit` null: the limit cannot be read, so nothing is called free or over. */
export function buildSlots(limit: number | null, running: readonly SlotThread[]): Slots {
  let next = 1;
  const rows = running.map((thread): SlotRow => {
    const heavy = thread.weight === 2;
    const slot = next;
    next += heavy ? 2 : 1;
    const last = next - 1;
    return {
      slot,
      ...(heavy ? { lastSlot: last, weight: 2 as const } : {}),
      threadId: thread.threadId,
      title: thread.title,
      over: limit !== null && last > limit,
    };
  });
  const occupied = next - 1;
  const free = limit === null ? 0 : Math.max(0, limit - occupied);
  const freeShown = Math.min(free, FREE_ROWS);
  return {
    rows,
    occupied,
    free,
    freeShown,
    freeHidden: free - freeShown,
    over: rows.filter((row) => row.over).length,
  };
}

/** Places the running subthreads take (a heavy one takes two); null when the list is unknown. */
export function placesUsed(running: readonly { weight: 1 | 2 }[] | null): number | null {
  return running === null ? null : running.reduce((sum, entry) => sum + entry.weight, 0);
}

const percent = (value: number, of: number) => Math.round((value / of) * 1000) / 10;

export type MarkKind = "min" | "max" | "ceiling" | "automatic";

const MARK_LABELS: Record<MarkKind, string> = {
  min: "rule minimum",
  max: "rule maximum",
  ceiling: "host ceiling",
  automatic: "host automatic limit",
};

/** What a mark on the scale stands for, as a short phrase for a tooltip or screen reader. */
export function markLabel(kind: MarkKind): string {
  return MARK_LABELS[kind];
}

/**
 * The subthread limit on a scale from 0 to the host's automatic limit, with
 * the rule's bounds and the host's ceiling marked. Null when either number is unknown.
 */
export function scaleMarks(input: {
  limit: number | null;
  min: number;
  max: number;
  automatic: number | null;
  /** What the host limit enforces now; marked only when it is above 0, below `automatic` and not already a mark. */
  ceiling?: number | null;
}): { fill: number; marks: { value: number; at: number; kind: MarkKind }[] } | null {
  const { limit, min, max, automatic, ceiling = null } = input;
  if (limit === null || automatic === null || automatic <= 0) return null;
  const bounds: { value: number; kind: MarkKind }[] = [
    { value: min, kind: "min" },
    { value: max, kind: "max" },
  ];
  const inside = bounds.filter(
    (bound, index) => bound.value > 0 && bound.value < automatic && bounds.findIndex((other) => other.value === bound.value) === index,
  );
  const hostCeiling: { value: number; kind: MarkKind }[] =
    ceiling !== null && ceiling > 0 && ceiling < automatic && !inside.some((bound) => bound.value === ceiling)
      ? [{ value: ceiling, kind: "ceiling" }]
      : [];
  const marks = [...inside, ...hostCeiling]
    .sort((a, b) => a.value - b.value)
    .concat({ value: automatic, kind: "automatic" })
    .map((mark) => ({ value: mark.value, at: percent(mark.value, automatic), kind: mark.kind }));
  return { fill: Math.min(100, percent(limit, automatic)), marks };
}

/** The accessible name of the whole scale: the limit and, in order, what every mark stands for. */
export function scaleLabel(limit: number | null, automatic: number | null, marks: readonly { value: number; kind: MarkKind }[]): string {
  const list = marks.map((mark) => `${markLabel(mark.kind)} ${mark.value}`).join(", ");
  return `Limit ${limit} of ${automatic}; ${list}`;
}

/** The limit one step away, or null when there is nowhere to step. */
export function stepTarget(limit: number | null, delta: 1 | -1, automatic: number | null): number | null {
  if (limit === null || automatic === null) return null;
  const next = Math.min(automatic, limit + delta);
  return next < 0 || next === limit ? null : next;
}

/** The whole number a typed limit means, or null when it is not one from 0 to `automatic`. */
export function parseLimitDraft(draft: string, automatic: number | null): number | null {
  if (automatic === null) return null;
  const text = draft.trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return value <= automatic ? value : null;
}

export type PillLayout = "full" | "compact" | "text";

/** Content widths of the footer pill: with the flame, without it. */
const PILL_FULL_PX = 118;
const PILL_COMPACT_PX = 99;

/** What fits in `width` px of the footer row: everything, everything but the flame, or the old text line. */
export function pillLayout(width: number): PillLayout {
  if (width >= PILL_FULL_PX) return "full";
  return width >= PILL_COMPACT_PX ? "compact" : "text";
}
