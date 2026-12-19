/**
 * What a cleanup shows and what it may then remove.
 *
 * A plan is a list of rows the user sees and ticks. Nothing is removed from
 * the list as shown: just before applying, every source is read again and a
 * ticked row applies only if it is still there and unchanged.
 */

export const CLEANUP_KINDS = ["docker-cache", "docker-images", "terminals", "processes", "runtimes", "storage", "finished-subthreads"] as const;
export type CleanupKind = (typeof CLEANUP_KINDS)[number];

export interface CleanupRow {
  /** Unique in the plan and stable between two reads of the same thing. */
  id: string;
  kind: CleanupKind;
  title: string;
  detail: string | null;
  /** What removing it frees, when that is known. */
  bytes: number | null;
  /** Ticked when the plan is first shown. */
  preselected: boolean;
  /** Why this row is listed but cannot be removed; null when it can. */
  skipped: string | null;
  /** Changes whenever the thing behind the row is no longer the one shown. */
  fingerprint: string;
}

export interface KindReport {
  kind: CleanupKind;
  /** Why this kind cannot be read at all (Docker not running, PEPEL not installed); null when it can. */
  unavailable: string | null;
  /** Something to read before ticking rows of this kind. */
  note?: string;
  rows: CleanupRow[];
}

export interface ThreadActivity {
  /** A turn is running or starting. */
  running: boolean;
  /** Background commands, agents or workflows are still going. */
  busy: boolean;
  lastActivityAt: number | null;
}

/** No turn, nothing in the background, and no activity for the whole idle window. */
export function isIdleThread(thread: ThreadActivity, now: number, idleMinutes: number): boolean {
  if (thread.running || thread.busy || thread.lastActivityAt === null) return false;
  return now - thread.lastActivityAt >= idleMinutes * 60_000;
}

/**
 * Which ticked rows may be removed now. `shown` is the plan the user saw,
 * `fresh` the same sources read again. A ticked row applies as its fresh
 * self when it was shown removable, is still listed, is still removable and
 * has the same fingerprint; any other ticked row that was shown is stale.
 * Ids that were never shown are ignored.
 */
export function selectApplicable(
  shown: readonly CleanupRow[],
  selected: readonly string[],
  fresh: readonly CleanupRow[],
): { apply: CleanupRow[]; stale: CleanupRow[] } {
  const shownById = new Map(shown.map((row) => [row.id, row] as const));
  const freshById = new Map(fresh.map((row) => [row.id, row] as const));
  const apply: CleanupRow[] = [];
  const stale: CleanupRow[] = [];
  for (const id of new Set(selected)) {
    const was = shownById.get(id);
    if (was === undefined) continue;
    const now = freshById.get(id);
    if (was.skipped === null && now !== undefined && now.skipped === null && now.fingerprint === was.fingerprint) apply.push(now);
    else stale.push(was);
  }
  return { apply, stale };
}

export function totalBytes(rows: readonly Pick<CleanupRow, "bytes">[]): number {
  return rows.reduce((sum, row) => sum + (row.bytes ?? 0), 0);
}

/** Kinds whose rows share what they hold, so their sizes do not add up to what removing them frees. */
const OVERLAPPING: ReadonlySet<CleanupKind> = new Set(["docker-images"]);

/** Bytes over the rows whose sizes can be added. */
export function summedBytes(rows: readonly Pick<CleanupRow, "bytes" | "kind">[]): number {
  return totalBytes(rows.filter((row) => !OVERLAPPING.has(row.kind)));
}

const UNITS: Record<string, number> = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };

/** A size as Docker prints it (`141MB`, `20.72GB (35%)`), in bytes; null when it is not one. */
export function parseSize(text: string): number | null {
  const match = /^(\d+(?:\.\d+)?)\s*(B|kB|KB|MB|GB|TB)(?:\s|$)/.exec(text.trim());
  if (match === null) return null;
  return Math.round(Number(match[1]) * UNITS[match[2]]);
}

const DISK_UNITS = ["B", "kB", "MB", "GB", "TB"];

/** A size on disk in decimal units, at most one decimal: `141 MB`, `20.7 GB`. */
export function diskText(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  // Step up while the rounded figure would read as 1000 of the smaller unit.
  while (unit < DISK_UNITS.length - 1 && Math.round(value * 10) / 10 >= 1000) {
    value /= 1000;
    unit += 1;
  }
  const rounded = value >= 100 || unit === 0 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${DISK_UNITS[unit]}`;
}
