import { groupAgendaRecordings } from "./agenda-recordings.ts";
import type { CalendarEvent, CalendarRef } from "./calendar-provider.ts";
import { deduplicateEvents, eventKey, type CalendarLink } from "./event-linking.ts";

export type AgendaCard = { key: string; recordings?: CalendarEvent[]; events: CalendarEvent[]; displayEvent: CalendarEvent; writeRoute: CalendarRef | null; writeEvent: CalendarEvent | null };
export type AgendaFailure = { source: string; message: string };
export type CalendarSnapshot = { calendar: CalendarRef; status: "complete" | "partial" | "absent" };
export type UnmatchedEvent = { event: CalendarEvent; status: "awaiting-mirror" | "snapshot-incomplete" | "snapshot-absent" | "snapshot-unknown" };
export type AgendaResult = { cards: AgendaCard[]; ambiguous: CalendarEvent[][]; failures: AgendaFailure[]; calendarCandidates: CalendarLink[]; unmatchedEvents: CalendarEvent[]; unmatched: UnmatchedEvent[] };

export function aggregateAgenda(events: CalendarEvent[], calendars: CalendarRef[], calendarLinks: CalendarLink[], selectedRoutes: Record<string, string> = {}, failures: AgendaFailure[] = [], dismissedLinks: CalendarLink[] = [], completeCalendars?: CalendarRef[], snapshots?: CalendarSnapshot[]): AgendaResult {
  const calendarFor = (event: CalendarEvent) => calendars.find((calendar) => calendar.source === event.provider && calendar.accountId === event.accountId && calendar.calendarId === event.calendarId);
  const identity = (calendar: { source: string; accountId: string; calendarId: string }) => JSON.stringify([calendar.source, calendar.accountId, calendar.calendarId]);
  const visible = events.filter((event) => calendarFor(event)?.canRead);
  const result = deduplicateEvents(visible, [], calendarLinks);
  const preferred = new Map<string, string>();
  const missingStatus = new Map<string, UnmatchedEvent["status"]>();
  if (completeCalendars) for (const link of calendarLinks) {
    const connected = new Set([identity(link.left), identity(link.right)]);
    let changed = true;
    while (changed) { changed = false; for (const edge of calendarLinks) { const a = identity(edge.left); const b = identity(edge.right); if (connected.has(a) && !connected.has(b)) { connected.add(b); changed = true; } if (connected.has(b) && !connected.has(a)) { connected.add(a); changed = true; } } }
    const available = completeCalendars.filter((calendar) => calendar.canRead && connected.has(identity(calendar)) && calendars.some((visibleCalendar) => visibleCalendar.canRead && identity(visibleCalendar) === identity(calendar)));
    available.sort((a, b) => Number(b.source === "google") - Number(a.source === "google") || identity(a).localeCompare(identity(b)));
    const observed = snapshots?.filter((snapshot) => connected.has(identity(snapshot.calendar))) ?? [];
    const reason: UnmatchedEvent["status"] = available[0] ? "awaiting-mirror" : observed.some((snapshot) => snapshot.status === "partial") ? "snapshot-incomplete" : observed.length === connected.size && observed.every((snapshot) => snapshot.status === "absent") ? "snapshot-absent" : "snapshot-unknown";
    for (const key of connected) { preferred.set(key, available[0] ? identity(available[0]) : ""); missingStatus.set(key, reason); }
  }
  const unmatchedEvents: CalendarEvent[] = [];
  const unmatched: UnmatchedEvent[] = [];
  const groups = result.groups.filter((group) => {
    const shown = group.some((event) => { const calendar = calendarFor(event)!; const choice = preferred.get(identity(calendar)); return choice === undefined || choice === identity(calendar); });
    if (!shown) for (const event of group) {
      const eventCalendar = identity(calendarFor(event)!);
      const snapshot = snapshots?.find((item) => identity(item.calendar) === eventCalendar);
      const status = snapshot?.status === "partial" ? "snapshot-incomplete" : snapshot?.status === "absent" ? "snapshot-absent" : missingStatus.get(eventCalendar) ?? "snapshot-unknown";
      unmatchedEvents.push(event); unmatched.push({ event, status });
    }
    return shown;
  });
  const cards = groups.map((group) => {
    const key = group.map(eventKey).sort()[0];
    const displayEvent = group.find((event) => { const calendar = calendarFor(event)!; return preferred.get(identity(calendar)) === identity(calendar); }) ?? group[0];
    const writable = group.filter((event) => calendarFor(event)?.canWrite);
    const selected = selectedRoutes[key] === undefined ? writable.find((event) => event === displayEvent) ?? writable[0] : writable.find((event) => eventKey(event) === selectedRoutes[key]);
    return { key, events: group, displayEvent, writeRoute: selected ? calendarFor(selected) ?? null : null, writeEvent: selected ?? null };
  });
  const linked = [...calendarLinks, ...dismissedLinks];
  const calendarCandidates: CalendarLink[] = [];
  for (const google of calendars.filter((calendar) => calendar.canRead && calendar.source === "google")) {
    for (const mac of calendars.filter((calendar) => calendar.canRead && calendar.source === "eventkit")) {
      if (!linked.some((link) => (identity(link.left) === identity(google) && identity(link.right) === identity(mac)) || (identity(link.right) === identity(google) && identity(link.left) === identity(mac)))) calendarCandidates.push({ left: google, right: mac });
    }
  }
  return { cards: groupAgendaRecordings(cards), ambiguous: result.ambiguous, failures, calendarCandidates, unmatchedEvents, unmatched };
}
