import { expect, it, vi } from "vitest";
import { createGoogleCalendarProvider } from "./google-calendar.ts";

function attemptStore() {
  const data = new Map<string, "pending">();
  return { get: async (key: string) => data.get(key), set: async (key: string) => { data.set(key, "pending"); }, clear: async (key: string) => { data.delete(key); } };
}

it("keeps the master version loaded for editing and reports a later conflict", async () => {
  const masterPayload = { id: "master", etag: "master-version", organizer: { self: true }, summary: "Series", start: { dateTime: "2026-01-01T10:00:00Z" }, end: { dateTime: "2026-01-01T11:00:00Z" } };
  const request = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(masterPayload))).mockResolvedValueOnce(new Response(JSON.stringify(masterPayload))).mockResolvedValueOnce(new Response(null, { status: 412 }));
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const master = await provider.getSeries!(calendar, { provider: "google", accountId: "acct", calendarId: "cal", id: "instance", recurringEventId: "master", version: "instance-version", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A" });
  expect(master.title).toBe("Series");
  await expect(provider.updateEvent(calendar, master, { title: "Changed", mutation: { scope: "series", sendUpdates: "none" } })).rejects.toThrow("412");
  expect(String(request.mock.calls[0][0])).toContain("/events/master");
  expect(String(request.mock.calls[2][0])).toContain("/events/master?sendUpdates=none");
  expect(request.mock.calls[2][1].headers["If-Match"]).toBe("master-version");
});

it("lists every calendar page using the selected account", async () => {
  const request = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ id: "first", summary: "One", accessRole: "owner" }], nextPageToken: "next" }))).mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ id: "second", summary: "Two", accessRole: "reader" }] })));
  const provider = createGoogleCalendarProvider({ accountId: "selected", fetch: request as never, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendars = await provider.listCalendars();
  expect(calendars.map((item) => [item.accountId, item.calendarId, item.canWrite])).toEqual([["selected", "first", true], ["selected", "second", false]]);
  expect(String(request.mock.calls[0][0])).toContain("maxResults=250");
  expect(String(request.mock.calls[1][0])).toContain("pageToken=next");
});

it.each([
  [400, 404, "rejected"], [422, 410, "rejected"], [403, 404, "rejected"],
  [409, 404, "uncertain"], [500, 404, "uncertain"], [400, 500, "uncertain"],
])("classifies POST %i and lookup %i without guessing", async (postStatus, lookupStatus, expected) => {
  const store = new Map<string, "pending">();
  const createAttempts = { get: async (key: string) => store.get(key), set: async (key: string) => { store.set(key, "pending"); }, clear: async (key: string) => { store.delete(key); } };
  const request = vi.fn().mockResolvedValueOnce(new Response(null, { status: postStatus })).mockResolvedValueOnce(new Response(null, { status: lookupStatus }));
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, createAttempts, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const draft = { accountId: "acct", calendarId: "cal", idempotencyKey: "draft", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A" };
  expect((await provider.createEventOutcome!(calendar, draft)).status).toBe(expected);
  expect(store.size).toBe(expected === "uncertain" ? 1 : 0);
});

it("keeps a previous uncertain attempt pending after restart without another POST", async () => {
  const store = new Map<string, "pending">();
  const createAttempts = { get: async (key: string) => store.get(key), set: async (key: string) => { store.set(key, "pending"); }, clear: async (key: string) => { store.delete(key); } };
  const request = vi.fn().mockRejectedValueOnce(new Error("timeout")).mockRejectedValueOnce(new Error("lookup failed")).mockResolvedValueOnce(new Response(null, { status: 404 }));
  const deps = { accountId: "acct", fetch: request as never, createAttempts, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) };
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const draft = { accountId: "acct", calendarId: "cal", idempotencyKey: "draft", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A" };
  expect((await createGoogleCalendarProvider(deps).createEventOutcome!(calendar, draft)).status).toBe("uncertain");
  expect((await createGoogleCalendarProvider(deps).createEventOutcome!(calendar, draft)).status).toBe("uncertain");
  expect(request.mock.calls.filter((call: any[]) => call[1]?.method === "POST")).toHaveLength(1);
});

it("serializes parallel create requests for the same draft before the journal read", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const createAttempts = { get: async () => { await gate; return undefined; }, set: async () => {}, clear: async () => {} };
  const request = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 400 }));
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, createAttempts, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const draft = { accountId: "acct", calendarId: "cal", idempotencyKey: "parallel", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A" };
  const first = provider.createEventOutcome!(calendar, draft);
  await expect(provider.createEventOutcome!(calendar, draft)).resolves.toEqual({ status: "uncertain" });
  release(); await first;
  expect(request.mock.calls.filter((call: any[]) => call[1]?.method === "POST")).toHaveLength(1);
});

it("resolves a lost create response from the matching saved event", async () => {
  const store = new Map<string, "pending">();
  const createAttempts = { get: async (key: string) => store.get(key), set: async (key: string) => { store.set(key, "pending"); }, clear: async (key: string) => { store.delete(key); } };
  let saved: any;
  const request = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") { saved = JSON.parse(String(init.body)); throw new Error("lost response"); }
    return new Response(JSON.stringify(saved));
  });
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, createAttempts, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const draft = { accountId: "acct", calendarId: "cal", idempotencyKey: "draft", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A" };
  expect(await provider.createEventOutcome!(calendar, draft)).toMatchObject({ status: "created", event: { id: saved.id } });
  expect(store.size).toBe(1);
  expect(await provider.createEventOutcome!(calendar, draft)).toMatchObject({ status: "created", event: { id: saved.id } });
  expect(request.mock.calls.filter((call) => call[1]?.method === "POST")).toHaveLength(1);
});

it("does not contact Google if the durable attempt journal is unavailable", async () => {
  const request = vi.fn();
  const createAttempts = { get: async () => { throw new Error("storage offline"); }, set: async () => {}, clear: async () => {} };
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, createAttempts, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const draft = { accountId: "acct", calendarId: "cal", idempotencyKey: "draft", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A" };
  await expect(provider.createEventOutcome!(calendar, draft)).resolves.toEqual({ status: "uncertain" });
  expect(request).not.toHaveBeenCalled();
});

it.each([404, 410, 403, 500])("gets exactly one Google event and handles HTTP %i", async (status) => {
  const request = vi.fn(async (_url: string) => new Response(null, { status }));
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal/1", canRead: true, canWrite: true, name: "Calendar" };
  const result = provider.getEvent!(calendar, "event/1");
  if (status === 404 || status === 410) await expect(result).resolves.toBeNull(); else await expect(result).rejects.toThrow(String(status));
  expect(String(request.mock.calls[0][0])).toContain("/calendars/cal%2F1/events/event%2F1");
});

it("stops the normal list route immediately after Mail grant revocation despite a cached token", async () => {
  let granted = true;
  const mailToken = vi.fn(async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 3600000 }));
  const request = vi.fn(async () => new Response(JSON.stringify({ items: [] })));
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, mailToken, checkMailGrant: async () => granted });
  await expect(provider.listCalendars()).resolves.toEqual([]);
  granted = false;
  await expect(provider.listCalendars()).rejects.toThrow("grant");
  expect(request).toHaveBeenCalledTimes(1);
  expect(mailToken).toHaveBeenCalledTimes(1);
});

it("exposes event-specific guest rights independently of calendar writability", async () => {
  const request = vi.fn(async () => new Response(JSON.stringify({ items: [
    { id: "organizer", organizer: { self: true }, start: { date: "2026-01-01" }, end: { date: "2026-01-02" } },
    { id: "guest", organizer: { self: false }, attendees: [{ email: "self@example.invalid", self: true }], guestsCanModify: false, guestsCanInviteOthers: false, start: { date: "2026-01-01" }, end: { date: "2026-01-02" } },
    { id: "invite", organizer: { self: false }, attendees: [{ email: "self@example.invalid", self: true }], guestsCanInviteOthers: true, start: { date: "2026-01-01" }, end: { date: "2026-01-02" } },
  ] })));
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const events = await provider.listEvents(calendar);
  expect(events.map((e) => [e.canEditEvent, e.canAddGuests, e.canRemoveGuests])).toEqual([[true, true, true], [false, false, false], [false, true, false]]);
});

it("refuses guest removal on the server path when Google reports no such right", async () => {
  const request = vi.fn(async () => new Response(JSON.stringify({ id: "event", etag: "v1", organizer: { self: false }, guestsCanModify: false, guestsCanInviteOthers: true, attendees: [{ email: "guest@example.invalid" }, { email: "self@example.invalid", self: true }] })));
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const event = { provider: "google" as const, accountId: "acct", calendarId: "cal", id: "event", version: "v1", start: "2026-01-01", end: "2026-01-02", allDay: true, title: "A", canRemoveGuests: true };
  await expect(provider.updateEvent(calendar, event, { attendees: [{ email: "self@example.invalid" }] })).rejects.toThrow("permission");
  expect(request).toHaveBeenCalledTimes(1);
});

it("does not trust forged edit or delete rights from the client", async () => {
  const request = vi.fn(async () => new Response(JSON.stringify({ id: "event", etag: "v1", organizer: { self: false }, guestsCanModify: false, guestsCanInviteOthers: false, attendees: [{ email: "self@example.invalid", self: true }], summary: "Original", start: { date: "2026-01-01" }, end: { date: "2026-01-02" } })));
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const event = { provider: "google" as const, accountId: "acct", calendarId: "cal", id: "event", version: "v1", start: "2026-01-01", end: "2026-01-02", allDay: true, title: "Original", canEditEvent: true };
  await expect(provider.updateEvent(calendar, event, { title: "Changed" })).rejects.toThrow("permission");
  await expect(provider.deleteEvent(calendar, event)).rejects.toThrow("permission");
  expect(request).toHaveBeenCalledTimes(2);
});

it("allows an authorized guest to add an invitee without writing other fields", async () => {
  const current = { id: "event", etag: "v1", organizer: { self: false }, guestsCanInviteOthers: true, attendees: [{ email: "self@example.invalid", self: true }], summary: "Original", start: { date: "2026-01-01" }, end: { date: "2026-01-02" } };
  const request = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(current))).mockResolvedValueOnce(new Response(JSON.stringify(current)));
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const event = { provider: "google" as const, accountId: "acct", calendarId: "cal", id: "event", version: "v1", start: "2026-01-01", end: "2026-01-02", allDay: true, title: "Original" };
  await provider.updateEvent(calendar, event, { title: "Original", start: "2026-01-01", end: "2026-01-02", allDay: true, attendees: [{ email: "self@example.invalid" }, { email: "new@example.invalid" }] });
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ attendees: [{ email: "self@example.invalid", self: true }, { email: "new@example.invalid" }] });
});

it("reconciles an uncertain create with guests using one stable event id", async () => {
  let saved: any; let posts = 0;
  const request = vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (init?.method === "POST") { posts++; saved = JSON.parse(String(init.body)); throw new Error("connection lost after insert"); }
    return new Response(JSON.stringify({ ...saved, start: { dateTime: "2026-01-01T10:00:00Z" }, end: { dateTime: "2026-01-01T11:00:00Z" } }));
  });
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, createAttempts: attemptStore(), vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const event = await provider.createEvent(calendar, { accountId: "acct", calendarId: "cal", idempotencyKey: "draft-123", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A", attendees: [{ email: "guest@example.invalid" }] });
  expect(event.id).toBe(saved.id);
  expect(posts).toBe(1);
  expect(String(request.mock.calls[1][0])).toContain(`/events/${saved.id}`);
});

it("does not send a second invitation when a draft is retried after an uncertain result", async () => {
  let saved: any; let invitations = 0; let lookup = 0;
  const request = vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      if (saved) { expect(body.id).toBe(saved.id); return new Response(null, { status: 409 }); }
      saved = body; invitations++; throw new Error("connection lost");
    }
    if (++lookup === 1) throw new Error("lookup unavailable");
    return new Response(JSON.stringify(saved));
  });
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, createAttempts: attemptStore(), vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const draft = { accountId: "acct", calendarId: "cal", idempotencyKey: "same-draft", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A", attendees: [{ email: "guest@example.invalid" }] };
  await expect(provider.createEvent(calendar, draft)).rejects.toThrow();
  await expect(provider.createEvent(calendar, draft)).resolves.toMatchObject({ id: saved.id });
  expect(invitations).toBe(1);
  await expect(provider.createEvent(calendar, { ...draft, title: "Changed" })).rejects.toThrow("uncertain");
  expect(invitations).toBe(1);
});

it("keeps all-day date encoding when only the end date changes", async () => {
  const request = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ id: "event", etag: "v1", organizer: { self: true }, start: { date: "2026-01-01" }, end: { date: "2026-01-02" } }))).mockResolvedValueOnce(new Response(JSON.stringify({ id: "event", start: { date: "2026-01-01" }, end: { date: "2026-01-03" } })));
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  await provider.updateEvent(calendar, { provider: "google", accountId: "acct", calendarId: "cal", id: "event", version: "v1", start: "2026-01-01", end: "2026-01-02", allDay: true, title: "A" }, { end: "2026-01-03" });
  expect(JSON.parse(request.mock.calls[1][1].body).end).toEqual({ date: "2026-01-03" });
});

it("does not send attendees when editing the title with the same guest emails", async () => {
  const request = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ id: "event", etag: "v1", organizer: { self: true }, attendees: [{ email: "guest@example.invalid", responseStatus: "accepted", optional: true }] }))).mockResolvedValueOnce(new Response(JSON.stringify({ id: "event", start: { dateTime: "2026-01-01T10:00:00Z" }, end: { dateTime: "2026-01-01T11:00:00Z" } })));
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const event = { provider: "google" as const, accountId: "acct", calendarId: "cal", id: "event", version: "v1", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A", attendees: [{ email: "guest@example.invalid", responseStatus: "accepted" }] };
  await provider.updateEvent(calendar, event, { title: "New", attendees: [{ email: "GUEST@example.invalid" }] });
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ summary: "New" });
});

it("preserves existing guest fields when changing the guest list", async () => {
  const existing = { email: "guest@example.invalid", displayName: "Guest", responseStatus: "accepted", optional: true, additionalGuests: 2, comment: "note", resource: true, self: true };
  const request = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ id: "event", etag: "v1", organizer: { self: true }, attendees: [existing, { email: "removed@example.invalid", responseStatus: "declined" }] }))).mockResolvedValueOnce(new Response(JSON.stringify({ id: "event", start: { dateTime: "2026-01-01T10:00:00Z" }, end: { dateTime: "2026-01-01T11:00:00Z" } })));
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const event = { provider: "google" as const, accountId: "acct", calendarId: "cal", id: "event", version: "v1", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A", attendees: [{ email: "guest@example.invalid" }, { email: "removed@example.invalid" }] };
  await provider.updateEvent(calendar, event, { attendees: [{ email: "guest@example.invalid" }, { email: "new@example.invalid" }] });
  expect(JSON.parse(request.mock.calls[1][1].body).attendees).toEqual([existing, { email: "new@example.invalid" }]);
  expect(request.mock.calls[1][1].headers["If-Match"]).toBe("v1");
});

it.each([
  [{ id: "event", etag: "changed", attendees: [] }, "changed"],
  [{ id: "event", etag: "v1", attendeesOmitted: true, attendees: [] }, "incomplete"],
])("refuses to patch when the original attendee snapshot is unsafe", async (snapshot, message) => {
  const request = vi.fn().mockResolvedValue(new Response(JSON.stringify(snapshot)));
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const event = { provider: "google" as const, accountId: "acct", calendarId: "cal", id: "event", version: "v1", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A" };
  await expect(provider.updateEvent(calendar, event, { attendees: [{ email: "guest@example.invalid" }] })).rejects.toThrow(message);
  expect(request).toHaveBeenCalledTimes(1);
});

it("does not post or reconcile after cancellation while waiting for a token", async () => {
  let release!: (value: { accessToken: string; expiresAt: number }) => void;
  let tokenStarted!: () => void;
  const started = new Promise<void>((resolve) => { tokenStarted = resolve; });
  const token = new Promise<{ accessToken: string; expiresAt: number }>((resolve) => { release = resolve; });
  const request = vi.fn();
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, vaultToken: async () => { tokenStarted(); return token; } });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const controller = new AbortController();
  const pending = provider.createMeetingEvent!(calendar, { accountId: "acct", calendarId: "cal", meetingId: "meeting", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A" }, controller.signal);
  await started; controller.abort(); release({ accessToken: "synthetic", expiresAt: Date.now() + 600000 });
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(request).not.toHaveBeenCalled();
});

it("does not reconcile when an in-flight create is aborted", async () => {
  let started!: () => void;
  const postStarted = new Promise<void>((resolve) => { started = resolve; });
  const request = vi.fn((_url: unknown, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    started(); init.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
  }));
  const provider = createGoogleCalendarProvider({ accountId: "acct", fetch: request as never, vaultToken: async () => ({ accessToken: "synthetic", expiresAt: Date.now() + 600000 }) });
  const calendar = { source: "google" as const, accountId: "acct", calendarId: "cal", canRead: true, canWrite: true, name: "Calendar" };
  const controller = new AbortController();
  const pending = provider.createMeetingEvent!(calendar, { accountId: "acct", calendarId: "cal", meetingId: "meeting", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A" }, controller.signal);
  await postStarted; controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(request).toHaveBeenCalledTimes(1);
});

it('listCalendars exposes only allowlisted Google 403 reasons', async () => {
  const provider = createGoogleCalendarProvider({ accountId: 'a', vaultToken: async () => ({ accessToken: 'secret', expiresAt: Date.now() + 100000 }), fetch: async () => new Response(JSON.stringify({ error: { message: 'secret', errors: [{ reason: 'insufficientPermissions' }, { reason: 'secret' }] } }), { status: 403 }) });
  await expect(provider.listCalendars()).rejects.toThrow('Google Calendar request failed (403): insufficientPermissions');
});


it.each([
  [{ error: { errors: [{ reason: "secret" }], message: "secret" } }, "Google Calendar request failed (403)"],
  [{ error: { details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "domainPolicy" }], errors: [{ reason: "quotaExceeded" }] } }, "Google Calendar request failed (403): domainPolicy"],
  [{ error: { errors: [{ reason: "quotaExceeded" }] } }, "Google Calendar request failed (403): quotaExceeded"],
])('sanitizes and prioritizes Google error reasons', async (body, expected) => {
  const provider = createGoogleCalendarProvider({ accountId: "a", vaultToken: async () => ({ accessToken: "secret", expiresAt: Date.now() + 100000 }), fetch: async () => new Response(JSON.stringify(body), { status: 403 }) });
  await expect(provider.listCalendars()).rejects.toThrow(expected);
  try { await provider.listCalendars(); } catch (error) { expect((error as Error).message).toBe(expected); }
});

it('returns JSON-safe calendars and events when Google omits optional fields', async () => {
  const request = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ id: 'secondary' }] }))).mockResolvedValueOnce(new Response(JSON.stringify({ items: [{ id: 'event', attendees: [{ email: 'a@example.invalid' }] }] })));
  const provider = createGoogleCalendarProvider({ accountId: 'a', vaultToken: async () => ({ accessToken: 'token', expiresAt: Date.now() + 100000 }), fetch: request });
  const calendars = await provider.listCalendars();
  const events = await provider.listEvents(calendars[0]);
  expect(calendars).toStrictEqual(JSON.parse(JSON.stringify(calendars)));
  expect(events).toStrictEqual(JSON.parse(JSON.stringify(events)));
});
