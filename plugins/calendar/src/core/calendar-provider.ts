export type ProviderKind = "google" | "eventkit";
export type CalendarRef = {
  source: ProviderKind;
  accountId: string;
  calendarId: string;
  canRead: boolean;
  canWrite: boolean;
  name: string;
  primary?: boolean;
};
export type CalendarEvent = {
  provider: ProviderKind;
  accountId: string;
  calendarId: string;
  id: string;
  iCalUID?: string;
  originalStart?: string;
  recurringEventId?: string;
  start: string;
  end: string;
  allDay: boolean;
  timeZone?: string;
  title: string;
  description?: string;
  location?: string;
  attendees?: Array<{ email: string; name?: string; responseStatus?: string; organizer?: boolean }>;
  recurrence?: string[];
  conferenceUrl?: string;
  meetingId?: string;
  version?: string;
  accessRole?: string;
  canEditEvent?: boolean;
  canAddGuests?: boolean;
  canRemoveGuests?: boolean;
};
export type EventDraft = Omit<CalendarEvent, "provider" | "id" | "version" | "accessRole"> & {
  idempotencyKey?: string;
  mutation?: { scope: "occurrence" | "series"; originalStart?: string; sendUpdates: "all" | "externalOnly" | "none" };
};
export type CalendarCreateOutcome = { status: "created"; event: CalendarEvent } | { status: "rejected"; reason: "invalid" | "forbidden" } | { status: "uncertain" };
export type CalendarProvider = {
  readonly kind: ProviderKind;
  listCalendars(): Promise<CalendarRef[]>;
  listEvents(calendar: CalendarRef, range?: { from?: string; to?: string }): Promise<CalendarEvent[]>;
  getEvent?(calendar: CalendarRef, eventId: string, signal?: AbortSignal): Promise<CalendarEvent | null>;
  getSeries?(calendar: CalendarRef, event: CalendarEvent): Promise<CalendarEvent>;
  createEvent(calendar: CalendarRef, draft: EventDraft): Promise<CalendarEvent>;
  createEventOutcome?(calendar: CalendarRef, draft: EventDraft): Promise<CalendarCreateOutcome>;
  updateEvent(calendar: CalendarRef, event: CalendarEvent, changes: Partial<EventDraft>): Promise<CalendarEvent>;
  deleteEvent(calendar: CalendarRef, event: CalendarEvent, mutation?: EventDraft["mutation"]): Promise<void>;
  findMeetingEvent?(calendar: CalendarRef, meetingId: string, signal?: AbortSignal): Promise<CalendarEvent | null>;
  createMeetingEvent?(calendar: CalendarRef, draft: EventDraft & { meetingId: string }, signal?: AbortSignal): Promise<{ event: CalendarEvent; status: "created" | "already_exists" | "uncertain" }>;
};

export function eventOccurrenceId(input: { provider: ProviderKind; calendarId: string; eventId: string; originalStart?: string }): string {
  return [input.provider, input.calendarId, input.eventId, input.originalStart ?? ""].join(":");
}
