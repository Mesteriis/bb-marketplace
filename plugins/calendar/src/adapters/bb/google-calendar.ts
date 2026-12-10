import type { CalendarCreateOutcome, CalendarEvent, CalendarProvider, CalendarRef, EventDraft } from "../../core/calendar-provider.ts";

type GoogleEvent = Record<string, any>;
type GoogleCalendar = Record<string, any>;
class GoogleRequestError extends Error { constructor(readonly status: number, reason?: string) { super(`Google Calendar request failed (${status})${reason ? `: ${reason}` : ""}`); } }
const googleReasons = new Set(["insufficientPermissions", "forbidden", "accessNotConfigured", "dailyLimitExceeded", "rateLimitExceeded", "userRateLimitExceeded", "domainPolicy", "quotaExceeded", "PERMISSION_DENIED", "SERVICE_DISABLED", "ACCESS_TOKEN_SCOPE_INSUFFICIENT", "API_KEY_SERVICE_BLOCKED", "CONSUMER_INVALID", "RATE_LIMIT_EXCEEDED", "QUOTA_EXCEEDED"]);
async function googleErrorReason(response: Response): Promise<string | undefined> {
  try {
    const body = await response.json();
    const details = Array.isArray(body?.error?.details) ? body.error.details : [];
    const errors = Array.isArray(body?.error?.errors) ? body.error.errors : [];
    const candidates = [
      ...details.filter((detail: any) => detail?.["@type"] === "type.googleapis.com/google.rpc.ErrorInfo").map((detail: any) => detail.reason),
      ...errors.map((error: any) => error?.reason),
    ];
    return candidates.find((candidate) => typeof candidate === "string" && googleReasons.has(candidate));
  } catch { return undefined; }
}
type Token = { accessToken: string; expiresAt?: number };
const activeCreates = new Set<string>();
export type GoogleCalendarDependencies = {
  accountId: string;
  fetch?: typeof fetch;
  mailToken?: (accountId: string, right: "google.calendar") => Promise<{ accessToken: string; expiresAt: number } | null>;
  checkMailGrant?: (accountId: string) => Promise<boolean>;
  vaultToken?: (accountId: string) => Promise<{ accessToken: string; expiresAt: number } | null>;
  createAttempts?: { get(key: string): Promise<"pending" | undefined>; set(key: string): Promise<void>; clear(key: string): Promise<void> };
};
const api = "https://www.googleapis.com/calendar/v3";
function permissions(event: GoogleEvent) {
  const organizer = event.organizer?.self === true;
  const guest = event.attendees?.some((a: GoogleEvent) => a.self === true) === true;
  const editable = !event.locked && (organizer || (guest && event.guestsCanModify === true));
  return { canEditEvent: editable, canAddGuests: editable || (!event.locked && guest && event.guestsCanInviteOthers !== false), canRemoveGuests: editable };
}
function safeDate(value: any): string { return value?.dateTime ?? value?.date ?? ""; }
function fromGoogle(accountId: string, calendarId: string, e: GoogleEvent): CalendarEvent {
  return JSON.parse(JSON.stringify({ provider: "google", accountId, calendarId, id: e.id, iCalUID: e.iCalUID, recurringEventId: e.recurringEventId, originalStart: e.originalStartTime ? safeDate(e.originalStartTime) : undefined,
    start: safeDate(e.start), end: safeDate(e.end), allDay: Boolean(e.start?.date), timeZone: e.start?.timeZone, title: e.summary ?? "",
    description: e.description, location: e.location, attendees: e.attendees?.map((a: any) => ({ email: a.email, name: a.displayName, responseStatus: a.responseStatus, organizer: a.organizer })),
    recurrence: e.recurrence, conferenceUrl: e.hangoutLink, meetingId: e.extendedProperties?.private?.meetingId, version: e.etag, accessRole: e.accessRole, ...permissions(e) }));
}
function toGoogle(e: Partial<EventDraft>): GoogleEvent {
  const date = (value: string, allDay: boolean, zone?: string) => allDay ? { date: value.slice(0, 10) } : { dateTime: value, ...(zone ? { timeZone: zone } : {}) };
  return { ...(e.title !== undefined ? { summary: e.title } : {}), ...(e.description !== undefined ? { description: e.description } : {}),
    ...(e.location !== undefined ? { location: e.location } : {}), ...(e.start ? { start: date(e.start, Boolean(e.allDay), e.timeZone) } : {}),
    ...(e.end ? { end: date(e.end, Boolean(e.allDay), e.timeZone) } : {}), ...(e.attendees ? { attendees: e.attendees.map((a) => ({ email: a.email, displayName: a.name })) } : {}),
    ...(e.recurrence ? { recurrence: e.recurrence } : {}), ...(e.meetingId ? { extendedProperties: { private: { meetingId: e.meetingId } } } : {}) };
}
export function createGoogleCalendarProvider(deps: GoogleCalendarDependencies): CalendarProvider {
  const request = deps.fetch ?? fetch;
  let token: Token | null = null;
  async function accessToken(): Promise<string> {
    if (token && (!token.expiresAt || token.expiresAt > Date.now() + 30_000)) return token.accessToken;
    const mail = await deps.mailToken?.(deps.accountId, "google.calendar");
    if (mail) { token = mail; return mail.accessToken; }
    const fallback = await deps.vaultToken?.(deps.accountId);
    if (!fallback?.accessToken) throw new Error("Google Calendar authentication is not configured");
    token = fallback; return fallback.accessToken;
  }
  async function call(path: string, init?: RequestInit): Promise<any> {
    init?.signal?.throwIfAborted();
    if (deps.mailToken && (!deps.checkMailGrant || !(await deps.checkMailGrant(deps.accountId)))) { token = null; throw new Error("Google Calendar Mail grant is not available"); }
    const access = await accessToken();
    init?.signal?.throwIfAborted();
    if (deps.mailToken && (!deps.checkMailGrant || !(await deps.checkMailGrant(deps.accountId)))) throw new Error("Google Calendar Mail grant is not available");
    const response = await request(`${api}${path}`, { ...init, headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json", ...init?.headers } });
    if (!response.ok) {
      const reason = response.status === 403 && path.startsWith("/users/me/calendarList?")
        ? await googleErrorReason(response) : undefined;
      throw new GoogleRequestError(response.status, reason);
    }
    return response.status === 204 ? null : response.json();
  }
  async function allPages<T>(path: string, field: string, signal?: AbortSignal): Promise<T[]> {
    const items: T[] = []; let pageToken: string | undefined;
    do { const page = await call(`${path}${path.includes("?") ? "&" : "?"}maxResults=${path.startsWith("/users/me/calendarList") ? "250" : "2500"}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`, { signal });
      items.push(...(page[field] ?? [])); pageToken = page.nextPageToken; } while (pageToken);
    return items;
  }
  async function mutationTarget(calendar: CalendarRef, event: CalendarEvent, scope?: "occurrence" | "series") {
    if (event.recurringEventId && !scope) throw new Error("Choose occurrence or series");
    if (scope === "series" && event.recurringEventId) throw new Error("Load the series before editing it");
    if (!event.version) throw new Error("Event version unavailable");
    return { id: event.id, version: event.version };
  }
  return { kind: "google",
    async listCalendars() { const calendars = await allPages<GoogleCalendar>("/users/me/calendarList", "items"); return calendars.map((c) => ({ source: "google", accountId: deps.accountId, calendarId: c.id, name: c.summary ?? c.id, primary: c.primary === true, canRead: true, canWrite: c.accessRole === "owner" || c.accessRole === "writer" })); },
    async getEvent(calendar, eventId, signal) { try { const result = await call(`/calendars/${encodeURIComponent(calendar.calendarId)}/events/${encodeURIComponent(eventId)}`, { signal }); return fromGoogle(calendar.accountId, calendar.calendarId, result); } catch (error) { if (error instanceof GoogleRequestError && (error.status === 404 || error.status === 410)) return null; throw error; } },
    async getSeries(calendar, event) { if (!event.recurringEventId) throw new Error("Event is not an occurrence"); const master = await call(`/calendars/${encodeURIComponent(calendar.calendarId)}/events/${encodeURIComponent(event.recurringEventId)}`); if (!master.etag) throw new Error("Series version unavailable"); return fromGoogle(calendar.accountId, calendar.calendarId, master); },
    async listEvents(calendar, range) { const params = new URLSearchParams({ singleEvents: "true", showDeleted: "false" }); if (range?.from) params.set("timeMin", range.from); if (range?.to) params.set("timeMax", range.to); const events = await allPages<GoogleEvent>(`/calendars/${encodeURIComponent(calendar.calendarId)}/events?${params}`, "items"); return events.filter((e) => e.status !== "cancelled").map((e) => fromGoogle(calendar.accountId, calendar.calendarId, e)); },
    async createEventOutcome(calendar, draft): Promise<CalendarCreateOutcome> {
      const key = draft.idempotencyKey;
      if (!key || key.length > 200 || !deps.createAttempts || calendar.accountId !== deps.accountId || draft.accountId !== calendar.accountId || draft.calendarId !== calendar.calendarId) return { status: "uncertain" };
      const lock = JSON.stringify([deps.accountId, calendar.calendarId, key]);
      if (activeCreates.has(lock)) return { status: "uncertain" };
      activeCreates.add(lock);
      try {
        const journalKey = `calendar-create:${await deterministicEventId(lock)}`;
        const eventId = `c${await deterministicEventId(key)}`;
        const payload = toGoogle(draft);
        const fingerprint = await deterministicEventId(JSON.stringify({ payload, sendUpdates: draft.mutation?.sendUpdates ?? "all" }));
        payload.id = eventId;
        payload.extendedProperties = { ...payload.extendedProperties, private: { ...payload.extendedProperties?.private, calendarCreateKey: eventId, calendarCreateFingerprint: fingerprint } };
        const base = `/calendars/${encodeURIComponent(calendar.calendarId)}/events`;
        const pending = await deps.createAttempts.get(journalKey);
        if (pending !== undefined && pending !== "pending") return { status: "uncertain" };
        let postError: unknown;
        if (!pending) {
          await deps.createAttempts.set(journalKey);
          try {
            const created = await call(`${base}?sendUpdates=${draft.mutation?.sendUpdates ?? "all"}`, { method: "POST", body: JSON.stringify(payload) });
            if (created.id !== eventId || created.extendedProperties?.private?.calendarCreateKey !== eventId || created.extendedProperties?.private?.calendarCreateFingerprint !== fingerprint) throw new Error("Unverifiable create response");
            const event = fromGoogle(calendar.accountId, calendar.calendarId, created);
            return { status: "created", event };
          } catch (error) { postError = error; }
        }
        try {
          const existing = await call(`${base}/${eventId}`);
          if (existing.id !== eventId || existing.extendedProperties?.private?.calendarCreateKey !== eventId || existing.extendedProperties?.private?.calendarCreateFingerprint !== fingerprint) return { status: "uncertain" };
          const event = fromGoogle(calendar.accountId, calendar.calendarId, existing);
          return { status: "created", event };
        } catch (lookupError) {
          if (!pending && lookupError instanceof GoogleRequestError && (lookupError.status === 404 || lookupError.status === 410) && postError instanceof GoogleRequestError && [400, 401, 403, 422].includes(postError.status)) {
            await deps.createAttempts.clear(journalKey);
            return { status: "rejected", reason: postError.status === 401 || postError.status === 403 ? "forbidden" : "invalid" };
          }
          return { status: "uncertain" };
        }
      } catch { return { status: "uncertain" }; }
      finally { activeCreates.delete(lock); }
    },
    async createEvent(calendar, draft) {
      const outcome = await this.createEventOutcome!(calendar, draft);
      if (outcome.status === "created") return outcome.event;
      throw new Error(outcome.status === "rejected" ? `Event creation rejected (${outcome.reason})` : "Event creation outcome is uncertain");
    },
    async updateEvent(calendar, event, changes) {
      const target = await mutationTarget(calendar, event, changes.mutation?.scope);
      const base = `/calendars/${encodeURIComponent(calendar.calendarId)}/events/${encodeURIComponent(target.id)}`;
      const payload = toGoogle({ ...changes, attendees: undefined, allDay: changes.allDay ?? event.allDay, timeZone: changes.timeZone ?? event.timeZone });
      const current = await call(base);
      if (current.etag !== target.version) throw new Error("Event has changed; reload before editing");
      const rights = permissions(current);
      const remote = fromGoogle(calendar.accountId, calendar.calendarId, current);
      const sameTime = (a: string, b: string) => a === b || (Number.isFinite(Date.parse(a)) && Date.parse(a) === Date.parse(b));
      const fieldChanged = (changes.title !== undefined && changes.title !== remote.title) || (changes.description !== undefined && changes.description !== (remote.description ?? "")) || (changes.location !== undefined && changes.location !== (remote.location ?? "")) || (changes.start !== undefined && !sameTime(changes.start, remote.start)) || (changes.end !== undefined && !sameTime(changes.end, remote.end)) || (changes.allDay !== undefined && changes.allDay !== remote.allDay) || (changes.timeZone !== undefined && changes.timeZone !== remote.timeZone) || changes.recurrence !== undefined;
      if (fieldChanged && !rights.canEditEvent) throw new Error("Missing permission to edit event");
      if (!rights.canEditEvent) for (const key of ["summary", "description", "location", "start", "end", "recurrence"]) delete payload[key];
      if (changes.attendees !== undefined) {
        if (current.attendeesOmitted || (current.attendees !== undefined && !Array.isArray(current.attendees))) throw new Error("Google returned an incomplete attendee list");
        const attendees: GoogleEvent[] = current.attendees ?? [];
        const normalize = (email: string) => email.trim().toLowerCase();
        if (attendees.some((attendee) => typeof attendee.email !== "string" || !attendee.email.trim())) throw new Error("Google returned an incomplete attendee list");
        const old = new Map(attendees.map((attendee) => [normalize(attendee.email), attendee]));
        const requested = changes.attendees.map((attendee) => normalize(attendee.email));
        if (old.size !== attendees.length || requested.some((email) => !email) || new Set(requested).size !== requested.length) throw new Error("Duplicate or invalid attendee");
        const adding = requested.some((email) => !old.has(email));
        const removing = [...old.keys()].some((email) => !requested.includes(email));
        if ((adding && !rights.canAddGuests) || (removing && !rights.canRemoveGuests)) throw new Error("Missing permission to change guests");
        if (adding || removing) {
          payload.attendees = changes.attendees.map((attendee, index) => old.get(requested[index]) ?? { email: attendee.email.trim(), ...(attendee.name ? { displayName: attendee.name } : {}) });
        }
      }
      const q = new URLSearchParams({ sendUpdates: changes.mutation?.sendUpdates ?? "all" });
      const e = await call(`${base}?${q}`, { method: "PATCH", headers: { "If-Match": target.version }, body: JSON.stringify(payload) });
      return fromGoogle(calendar.accountId, calendar.calendarId, e);
    },
    async deleteEvent(calendar, event, mutation) { const target = await mutationTarget(calendar, event, mutation?.scope); const base = `/calendars/${encodeURIComponent(calendar.calendarId)}/events/${encodeURIComponent(target.id)}`; const current = await call(base); if (current.etag !== target.version) throw new Error("Event has changed; reload before deleting"); if (!permissions(current).canEditEvent) throw new Error("Missing permission to delete event"); const q = new URLSearchParams({ sendUpdates: mutation?.sendUpdates ?? "all" }); await call(`${base}?${q}`, { method: "DELETE", headers: { "If-Match": target.version } }); },
    async findMeetingEvent(calendar, meetingId, signal) { const params = new URLSearchParams({ privateExtendedProperty: `meetingId=${meetingId}`, singleEvents: "true", showDeleted: "false" }); const matches = await allPages<GoogleEvent>(`/calendars/${encodeURIComponent(calendar.calendarId)}/events?${params}`, "items", signal); const active = matches.filter((e) => e.status !== "cancelled"); if (active.length > 1) throw new Error("Multiple events match the meeting"); return active.length ? fromGoogle(calendar.accountId, calendar.calendarId, active[0]) : null; },
    async createMeetingEvent(calendar, draft, signal) {
      const eventId = `m${await deterministicEventId(draft.idempotencyKey ?? draft.meetingId)}`;
      signal?.throwIfAborted();
      try { const created = await call(`/calendars/${encodeURIComponent(calendar.calendarId)}/events?sendUpdates=${draft.mutation?.sendUpdates ?? "all"}`, { method: "POST", signal, body: JSON.stringify({ ...toGoogle(draft), id: eventId }) }); return { event: fromGoogle(calendar.accountId, calendar.calendarId, created), status: "created" }; }
      catch (error) { signal?.throwIfAborted(); try { const existing = await call(`/calendars/${encodeURIComponent(calendar.calendarId)}/events/${eventId}`, { signal }); return { event: fromGoogle(calendar.accountId, calendar.calendarId, existing), status: "already_exists" }; }
        catch { signal?.throwIfAborted(); return { event: { ...draft, provider: "google", id: eventId, accountId: calendar.accountId, calendarId: calendar.calendarId }, status: "uncertain" }; } }
    },
  };
}

async function deterministicEventId(key: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
