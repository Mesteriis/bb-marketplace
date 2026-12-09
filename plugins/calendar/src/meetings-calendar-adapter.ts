import type { CalendarEvent, CalendarProvider, CalendarRef } from "./core/calendar-provider.js";
import { deduplicateEvents, type CalendarLink } from "./core/event-linking.js";
import type { MeetingCalendarEvent, MeetingEventWriter } from "./event-linking.js";

export type MeetingCalendarTarget = { provider: CalendarProvider; calendar: CalendarRef };
export function meetingCalendarId(calendar: CalendarRef): string {
  return JSON.stringify([calendar.source, calendar.accountId, calendar.calendarId]);
}

/** Supplies calendars from the same source registry used by the UI. */
export class MeetingSearchUncertain extends Error {
  constructor(public readonly calendarId: string = "", public readonly incomplete: boolean = false) { super("Meeting calendar search is incomplete or ambiguous"); }
}
export type MeetingTargets = { targets: MeetingCalendarTarget[]; complete: boolean };
export function createMeetingEventWriter(targets: () => Promise<MeetingCalendarTarget[] | MeetingTargets>, links: () => Promise<CalendarLink[]> = async () => []): MeetingEventWriter {
  const load = async (): Promise<MeetingTargets> => { const result = await targets(); return Array.isArray(result) ? {targets: result, complete: true} : result; };
  const convert = (event: CalendarEvent, key: string): MeetingCalendarEvent => ({ id: event.id, calendarId: meetingCalendarId({ source: event.provider, accountId: event.accountId, calendarId: event.calendarId, canRead: true, canWrite: true, name: "" }), calendarEventKey: key, originalStart: event.originalStart ?? null, start: Date.parse(event.start), end: Date.parse(event.end), title: event.title, guests: [], notify: false });
  return {
    async findByCalendarEventKey(key, signal) {
      const {targets: available, complete} = await load();
      const results = await Promise.allSettled(available.map(async ({provider, calendar}) => {
        if (key.startsWith("meeting:")) {
          if (!provider.findMeetingEvent) throw new Error("Meeting lookup unsupported");
          const event = await provider.findMeetingEvent(calendar, key.slice(8), signal);
          return event ? [event] : [];
        }
        if (key.startsWith("gcal:")) {
          const prefix = `gcal:${calendar.calendarId}:`;
          if (calendar.source !== "google" || !key.startsWith(prefix)) return [];
          const eventId = key.slice(prefix.length);
          if (!eventId || !provider.getEvent) throw new Error("Google event lookup unavailable");
          const event = await provider.getEvent(calendar, eventId, signal);
          return event && `gcal:${calendar.calendarId}:${event.id}` === key ? [event] : [];
        }
        const events = await provider.listEvents(calendar);
        return events.filter(event => {
          const start = event.originalStart ?? event.start;
          return event.iCalUID && Number.isFinite(Date.parse(start)) && `${event.iCalUID}#${new Date(start).toISOString()}` === key;
        });
      }));
      if (signal?.aborted) throw new Error("Meeting synchronization stopped");
      const matches = results.flatMap(result => result.status === "fulfilled" ? result.value : []);
      if (!complete || results.some(result => result.status === "rejected")) throw new MeetingSearchUncertain(matches[0] ? meetingCalendarId({source:matches[0].provider,accountId:matches[0].accountId,calendarId:matches[0].calendarId,canRead:true,canWrite:false,name:""}) : "", true);
      if (!matches.length) return null;
      if (key.startsWith("gcal:") && matches.length > 1) throw new MeetingSearchUncertain();
      const groups = deduplicateEvents(matches, [], await links()).groups;
      if (groups.length !== 1 || new Set(matches.map(event => JSON.stringify([event.provider,event.accountId,event.calendarId]))).size !== matches.length) throw new MeetingSearchUncertain(meetingCalendarId({source:matches[0].provider,accountId:matches[0].accountId,calendarId:matches[0].calendarId,canRead:true,canWrite:false,name:""}));
      matches.sort((a,b) => (a.provider === "google" ? 0 : 1) - (b.provider === "google" ? 0 : 1) || JSON.stringify([a.provider,a.accountId,a.calendarId,a.id]).localeCompare(JSON.stringify([b.provider,b.accountId,b.calendarId,b.id])));
      return convert(matches[0], key);
    },
    async canRetryCreate(calendarId) { return (await load()).targets.some(({provider, calendar}) => meetingCalendarId(calendar) === calendarId && provider.kind === "google" && !!provider.createMeetingEvent); },
    async create(event, options) {
      const target = (await load()).targets.find(({calendar}) => meetingCalendarId(calendar) === event.calendarId);
      if (!target || !target.calendar.canWrite || !target.provider.createMeetingEvent) throw new Error("Calendar cannot create meeting events");
      if (options.ownsAttempt && !await options.ownsAttempt()) throw new Error("Meeting attempt no longer owned");
      if (options.signal?.aborted || options.isStopped?.()) throw new Error("Meeting synchronization stopped");
      const meetingId = options.idempotencyKey.slice(8);
      const result = await target.provider.createMeetingEvent(target.calendar, { accountId: target.calendar.accountId, calendarId: target.calendar.calendarId, title: event.title, start: new Date(event.start).toISOString(), end: new Date(event.end).toISOString(), allDay: false, timeZone: "UTC", attendees: [], meetingId, idempotencyKey: options.idempotencyKey, mutation: { scope: "occurrence", sendUpdates: "none" } }, options.signal);
      if (result.status === "uncertain") throw new Error("Meeting event creation result is uncertain");
      return convert(result.event, event.calendarEventKey);
    },
    async update() { throw new Error("Meeting linking never edits calendar events"); },
  };
}
