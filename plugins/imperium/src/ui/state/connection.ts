// Состояние связи (P4-02): чистые переходы, часы передаются значением. `null` — «не подключено»: до первого
// подтверждения связь не заявляется ни живой, ни потерянной.
import { formatDate } from "../i18n/format.ts";
import type { ConnectionInfo } from "../ports.ts";

/** Предварительные, уточняются замером (ui-risks Р7). Решение владельца: сверка 15 с, «Связь потеряна» после 45 с. */
export const LINK_TIMING = { refreshMs: 15_000, lostAfterMs: 45_000 };
export type LinkTiming = typeof LINK_TIMING;

export type LinkEvent =
  /** The server answered a request for the shown data or its revision. */
  | { readonly type: "confirmed"; readonly at: number }
  /** A refresh failed or the realtime connection dropped: what is shown may be behind. */
  | { readonly type: "doubt" }
  /** An observation starts or ends: what was confirmed is no longer verified, and nothing says the link is down. */
  | { readonly type: "unobserved" }
  /**
   * `since`: when this observation started, so a reopened tab gets the full threshold before "lost".
   * `hiddenMs`: how long the document was hidden since the last confirmation or that start; it ages nothing.
   */
  | { readonly type: "tick"; readonly now: number; readonly since: number; readonly lostAfterMs: number; readonly hiddenMs?: number };

const staled = (link: ConnectionInfo): ConnectionInfo => (link.state === "stale" ? link : { ...link, state: "stale" });

/** Observed time without a confirmation: from the last one or from the start of the observation, less hidden time. */
function silentMs(lastConfirmedAt: Date | null, { now, since, hiddenMs = 0 }: Extract<LinkEvent, { type: "tick" }>): number {
  const confirmed = lastConfirmedAt?.getTime() ?? since;
  // A confirmation "from the future" means the clock was set back: age from the observation instead.
  const from = confirmed > now ? since : Math.max(confirmed, since);
  return now - from - hiddenMs;
}

/** Returns the same object when nothing changes. Within one observation only a confirmation leads out of `lost`. */
export function linkReducer(link: ConnectionInfo | null, event: LinkEvent): ConnectionInfo | null {
  if (event.type === "confirmed") return { state: "live", lastConfirmedAt: new Date(event.at) };
  if (link === null) return link;
  if (event.type === "unobserved") return staled(link);
  if (link.state === "lost") return link;
  if (event.type === "doubt") return staled(link);
  return silentMs(link.lastConfirmedAt, event) >= event.lostAfterMs ? { ...link, state: "lost" } : link;
}

/** «12:03» for today in that zone, with the date otherwise: an old time must not read as today's (R06-05). */
export function confirmedAtLabel(at: Date, now: number, timeZone: string): string {
  const full = formatDate(at.getTime(), timeZone);
  const [day, time] = full.split(", ") as [string, string];
  return formatDate(now, timeZone).startsWith(day) ? time : full;
}
