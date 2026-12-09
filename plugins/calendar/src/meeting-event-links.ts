import type { CalendarEvent } from "./core/calendar-provider";
export async function attachMeetingLinks(
  events: CalendarEvent[],
  find: (
    calendarId: string,
    eventId: string,
  ) => Promise<Array<{ meetingId: string }>>,
) {
  return Promise.all(
    events.map(async (event) => ({
      ...event,
      meetingIds: (
        await find(
          JSON.stringify([event.provider, event.accountId, event.calendarId]),
          event.id,
        )
      ).map((link) => link.meetingId),
    })),
  );
}
