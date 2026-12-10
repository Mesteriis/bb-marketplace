import type { CalendarRef } from "../core/calendar-provider";
const identity = (c: CalendarRef) =>
  JSON.stringify([c.source, c.accountId, c.calendarId]);
export async function loadAgenda<T>(
  calendars: CalendarRef[],
  hidden: string[],
  range: { from: string; to: string },
  fetchEvents: (
    calendar: CalendarRef,
    range: { from: string; to: string },
  ) => Promise<T[]>,
) {
  const visible = calendars.filter(
    (c) => c.canRead && !hidden.includes(identity(c)),
  );
  const pages = await Promise.allSettled(
    visible.map((c) => fetchEvents(c, range)),
  );
  return {
    events: pages.flatMap((p) => (p.status === "fulfilled" ? p.value : [])),
    complete: visible.filter((_, i) => pages[i].status === "fulfilled"),
    failures: visible
      .filter((_, i) => pages[i].status === "rejected")
      .map((c) => c.name),
  };
}
