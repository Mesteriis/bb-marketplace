import type { CalendarEvent } from "./core/calendar-provider";
export async function attachMeetingLinks(
  events: CalendarEvent[],
  find: (
    calendarId: string,
    eventId: string,
    originalStart: string | null,
  ) => Promise<Array<{ meetingId: string }>>,
) {
  return Promise.all(
    events.map(async (event) => ({
      ...event,
      meetingIds: (
        await find(
          JSON.stringify([event.provider, event.accountId, event.calendarId]),
          event.id,
          event.originalStart ?? null,
        )
      ).map((link) => link.meetingId),
    })),
  );
}
