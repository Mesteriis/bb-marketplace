import type { CalendarEvent, CalendarRef, ProviderKind } from "./calendar-provider.ts";

export type EventLink = { left: string; right: string };
export type CalendarIdentity = Pick<CalendarRef, "source" | "accountId" | "calendarId">;
export type CalendarLink = { left: CalendarIdentity; right: CalendarIdentity };
export type EventMatch = { groups: CalendarEvent[][]; ambiguous: CalendarEvent[][] };

const calendarKey = (calendar: CalendarIdentity) => JSON.stringify([calendar.source, calendar.accountId, calendar.calendarId]);
function occurrenceKey(event: CalendarEvent): string | null {
  const value = event.originalStart;
  const invalid = () => `invalid:${JSON.stringify([event.provider, event.accountId, event.calendarId, event.id, value ?? null])}`;
  if (value === undefined) return event.recurringEventId ? invalid() : null;
  if (event.allDay) return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `date:${value}` : invalid();
  if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return invalid();
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? `instant:${timestamp}` : invalid();
}
export function eventKey(event: CalendarEvent): string {
  return JSON.stringify([event.provider, event.accountId, event.calendarId, event.id, occurrenceKey(event)]);
}
function matchesKey(event: CalendarEvent, key: string): boolean {
  if (eventKey(event) === key) return true;
  try {
    const raw: unknown = JSON.parse(key);
    if (!Array.isArray(raw) || raw.length !== 5 || raw[0] !== event.provider || raw[1] !== event.accountId || raw[2] !== event.calendarId || raw[3] !== event.id || (raw[4] !== null && typeof raw[4] !== "string")) return false;
    return occurrenceKey({ ...event, originalStart: raw[4] ?? undefined }) === occurrenceKey(event);
  } catch { return false; }
}
function sameEvent(a: CalendarEvent, b: CalendarEvent, links: CalendarLink[]): boolean {
  const left = calendarKey({ source: a.provider, accountId: a.accountId, calendarId: a.calendarId });
  const right = calendarKey({ source: b.provider, accountId: b.accountId, calendarId: b.calendarId });
  const connected = new Set([left]);
  let changed = true;
  while (changed) { changed = false; for (const link of links) { const x = calendarKey(link.left); const y = calendarKey(link.right); if (connected.has(x) && !connected.has(y)) { connected.add(y); changed = true; } if (connected.has(y) && !connected.has(x)) { connected.add(x); changed = true; } } }
  return connected.has(right) && Boolean(a.iCalUID) && a.iCalUID === b.iCalUID && occurrenceKey(a) === occurrenceKey(b);
}
export function deduplicateEvents(events: CalendarEvent[], links: EventLink[] = [], calendars: CalendarLink[] = []): EventMatch {
  const groups: CalendarEvent[][] = [];
  const ambiguous: CalendarEvent[][] = [];
  for (const event of events) {
    const linked = links.find((link) => matchesKey(event, link.left) || matchesKey(event, link.right));
    const linkedKey = linked && (matchesKey(event, linked.left) ? linked.right : linked.left);
    const match = groups.find((group) => group.some((item) => (linkedKey !== undefined && matchesKey(item, linkedKey)) || sameEvent(item, event, calendars)));
    if (match) match.push(event); else groups.push([event]);
  }
  for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
    const a = groups[i][0]; const b = groups[j][0];
    if (a.iCalUID && a.iCalUID === b.iCalUID && occurrenceKey(a) === occurrenceKey(b)) ambiguous.push([a, b]);
  }
  return { groups, ambiguous };
}
export function selectWriteRoute(calendars: CalendarRef[], route: { provider: ProviderKind; accountId: string; calendarId: string }): CalendarRef {
  const selected = calendars.find((calendar) => calendar.source === route.provider && calendar.accountId === route.accountId && calendar.calendarId === route.calendarId);
  if (!selected?.canWrite) throw new Error("Selected calendar is missing or read-only");
  return selected;
}
