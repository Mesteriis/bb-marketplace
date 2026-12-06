// Which nightly copies (GitHub releases) stay, by the owner's decision of 05.12.2026: the last copy of each day for the last
// 30 days, and the last successful copy of every calendar month forever. Days and months are counted in UTC. Pure: the
// adapter lists the releases, deletes what this returns and never anything that is not an automatic copy.

const prefix = "ledger-auto-";
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const tagPattern = new RegExp(`^${prefix}(\\d{4})(\\d{2})(\\d{2})T(\\d{2})(\\d{2})(\\d{2})Z-(${uuid})$`, "u");
/** The window of daily copies: today and the 29 UTC days before it. */
export const dailyDays = 30;

/** The tag (and release name) of an automatic copy: `ledger-auto-<UTC second>-<run id>`. */
export function autoCopyTag(at: string, id: string) {
  return `${prefix}${new Date(at).toISOString().slice(0, 19).replace(/[-:]/gu, "")}Z-${id}`;
}

/** The time and run of an automatic copy's tag; `null` — not one (another release, a manual copy). */
export function parseAutoCopyTag(tag: string): { at: string; id: string } | null {
  const match = tagPattern.exec(tag);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, id] = match;
  const at = `${year}-${month}-${day}T${hour}:${minute}:${second}Z`;
  const date = new Date(at);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 19) + "Z" !== at ? null : { at, id };
}

export type AutoCopy = {
  tag: string;
  /** When it was made, an ISO instant. */
  at: string;
  /** Published with its file uploaded; a draft or a release without the file is not a copy and is never kept. */
  complete: boolean;
};

/** What to keep and what to delete, both in the order of time. A copy dated after `now` (the server's clock) is kept. */
export function retainCopies(copies: readonly AutoCopy[], now: string): { keep: string[]; drop: string[] } {
  const sorted = [...copies].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const today = Date.parse(now.slice(0, 10) + "T00:00:00Z");
  const firstDay = new Date(today - (dailyDays - 1) * 86_400_000).toISOString().slice(0, 10);
  const lastOf = new Map<string, string>();
  for (const copy of sorted) {
    if (!copy.complete) continue;
    const day = new Date(copy.at).toISOString().slice(0, 10);
    if (day >= firstDay) lastOf.set(`day:${day}`, copy.tag);
    lastOf.set(`month:${day.slice(0, 7)}`, copy.tag);
  }
  const kept = new Set(lastOf.values());
  const keep: string[] = [];
  const drop: string[] = [];
  for (const copy of sorted) (kept.has(copy.tag) || Date.parse(copy.at) > Date.parse(now) ? keep : drop).push(copy.tag);
  return { keep, drop };
}
