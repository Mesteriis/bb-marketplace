import type { CalendarEvent, CalendarProvider, CalendarRef, EventDraft } from "../../core/calendar-provider.ts";

/** Host supplied IPC to the native EventKit helper. Permission is requested only by requestAccess(), called from a user button. */
export type EventKitBridge = {
  requestAccess(): Promise<boolean>;
  listCalendars(): Promise<CalendarRef[]>;
  listEvents(calendarId: string, range?: { from?: string; to?: string }): Promise<CalendarEvent[]>;
  findMeetingEvent(calendarId: string, meetingId: string): Promise<CalendarEvent | null>;
  createEvent(calendarId: string, draft: EventDraft): Promise<CalendarEvent>;
  updateEvent(calendarId: string, eventId: string, changes: Partial<EventDraft>, expectedVersion?: string, originalStart?: string): Promise<CalendarEvent>;
  deleteEvent(calendarId: string, eventId: string, expectedVersion?: string, mutation?: EventDraft["mutation"]): Promise<void>;
};
export function createEventKitCalendarProvider(bridge: EventKitBridge): CalendarProvider & { requestAccess(): Promise<boolean> } {
  return {
    kind: "eventkit",
    requestAccess: () => bridge.requestAccess(),
    listCalendars: () => bridge.listCalendars(),
    listEvents: (calendar, range) => bridge.listEvents(calendar.calendarId, range),
    findMeetingEvent: (calendar, meetingId) => bridge.findMeetingEvent(calendar.calendarId, meetingId),
    async createMeetingEvent(calendar, draft, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const existing = await bridge.findMeetingEvent(calendar.calendarId, draft.meetingId);
      signal?.throwIfAborted();
      if (existing) return { event: existing, status: "already_exists" };
      try {
        signal?.throwIfAborted();
        return { event: await bridge.createEvent(calendar.calendarId, draft), status: "created" };
      }
      catch {
        signal?.throwIfAborted();
        const found = await bridge.findMeetingEvent(calendar.calendarId, draft.meetingId);
        signal?.throwIfAborted();
        if (found) return { event: found, status: "already_exists" };
        return { event: { ...draft, id: "", provider: "eventkit" }, status: "uncertain" };
      }
    },
    createEvent: (calendar, draft) => bridge.createEvent(calendar.calendarId, draft),
    updateEvent: (calendar, event, changes) => bridge.updateEvent(calendar.calendarId, event.id, changes, event.version, event.originalStart),
    deleteEvent: (calendar, event, mutation) => bridge.deleteEvent(calendar.calendarId, event.id, event.version, mutation ? { ...mutation, originalStart: mutation.originalStart ?? event.originalStart } : event.originalStart ? { scope: "occurrence", originalStart: event.originalStart, sendUpdates: "none" } : undefined),
  };
}
