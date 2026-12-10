import { describe, expect, it, vi } from "vitest";
import { createEventKitCalendarProvider, type EventKitBridge } from "./eventkit-calendar.js";
import type { CalendarEvent, CalendarRef } from "../../core/calendar-provider.js";

const calendar: CalendarRef = {source:"eventkit", accountId:"mac", calendarId:"cal", name:"test", canRead:true, canWrite:true};
const event: CalendarEvent = {provider:"eventkit", accountId:"mac", calendarId:"cal", id:"one", title:"A", start:"2026-01-01T10:00:00Z", end:"2026-01-01T11:00:00Z", allDay:false, originalStart:"2026-01-01T10:00:00Z", version:"1"};
describe("EventKit adapter", () => {
  it("passes the occurrence identity, version and mutation scope on updates and deletes", async () => {
    const bridge = { updateEvent: vi.fn(async () => event), deleteEvent: vi.fn(async () => undefined) } as unknown as EventKitBridge;
    const provider = createEventKitCalendarProvider(bridge);
    await provider.updateEvent(calendar, event, {title:"B", mutation:{scope:"occurrence",originalStart:event.originalStart,sendUpdates:"none"}});
    await provider.deleteEvent(calendar, event, {scope:"occurrence",originalStart:event.originalStart,sendUpdates:"none"});
    expect(bridge.updateEvent).toHaveBeenCalledWith("cal", "one", expect.objectContaining({title:"B"}), "1", event.originalStart);
    expect(bridge.deleteEvent).toHaveBeenCalledWith("cal", "one", "1", {scope:"occurrence",originalStart:event.originalStart,sendUpdates:"none"});
  });
  it("recovers a lost create response by meeting marker", async () => {
    const saved = { ...event, meetingId: "mtg_test" };
    const find = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(saved);
    const bridge = { findMeetingEvent: find, createEvent: vi.fn().mockRejectedValue(new Error("lost reply")) } as unknown as EventKitBridge;
    const provider = createEventKitCalendarProvider(bridge);
    const result = await provider.createMeetingEvent!(calendar, { accountId:"mac", calendarId:"cal", title:"A", start:event.start, end:event.end, allDay:false, meetingId:"mtg_test" });
    expect(result).toEqual({ event: saved, status: "already_exists" });
    expect(bridge.createEvent).toHaveBeenCalledTimes(1);
  });
  it("does not create or search again when stopped during the initial search", async () => {
    let finish!: (value: CalendarEvent | null) => void;
    const find = vi.fn(() => new Promise<CalendarEvent | null>(resolve => { finish = resolve; }));
    const create = vi.fn();
    const bridge = { findMeetingEvent: find, createEvent: create } as unknown as EventKitBridge;
    const provider = createEventKitCalendarProvider(bridge);
    const controller = new AbortController();
    const pending = provider.createMeetingEvent!(calendar, { accountId:"mac", calendarId:"cal", title:"A", start:event.start, end:event.end, allDay:false, meetingId:"mtg_test" }, controller.signal);
    controller.abort();
    finish(null);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(create).not.toHaveBeenCalled();
    expect(find).toHaveBeenCalledTimes(1);
  });
  it("serializes concurrent creates with one stable key and rejects changed payload", async () => {
    let finish!: (value: CalendarEvent) => void;
    const create = vi.fn(() => new Promise<CalendarEvent>(resolve => { finish = resolve; }));
    const bridge = { findMeetingEvent: vi.fn().mockResolvedValue(null), createEvent: create } as unknown as EventKitBridge;
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(":memory:");
    const provider = createEventKitCalendarProvider(bridge, db as never);
    const draft = { accountId:"mac", calendarId:"cal", title:"A", start:event.start, end:event.end, allDay:false, idempotencyKey:"draft-1" };
    const first = provider.createEvent(calendar, draft);
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await expect(provider.createEvent(calendar, {...draft, title:"different"})).rejects.toThrow();
    const second = provider.createEvent(calendar, draft);
    finish(event);
    expect(await first).toEqual(event);
    expect(await second).toEqual(event);
    expect(create).toHaveBeenCalledTimes(1);
    db.close();
  });
  it("recovers after a lost response and refuses another payload after restart", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(":memory:");
    let found: CalendarEvent | null = null;
    const create = vi.fn(async () => { found = event; throw new Error("lost"); });
    const bridge = { findMeetingEvent: vi.fn(async () => found), createEvent: create } as unknown as EventKitBridge;
    const draft = {accountId:"mac", calendarId:"cal", title:"A", start:event.start, end:event.end, allDay:false, idempotencyKey:"same"};
    expect(await createEventKitCalendarProvider(bridge, db as never).createEvent(calendar, draft)).toEqual(event);
    expect(await createEventKitCalendarProvider(bridge, db as never).createEvent(calendar, draft)).toEqual(event);
    await expect(createEventKitCalendarProvider(bridge, db as never).createEvent(calendar, {...draft, title:"other"})).rejects.toThrow("другого события");
    expect(create).toHaveBeenCalledTimes(1);
    db.close();
  });
  it("does not repeat an unresolved create", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(":memory:");
    const create = vi.fn().mockRejectedValue(new Error("lost"));
    const bridge = { findMeetingEvent: vi.fn().mockResolvedValue(null), createEvent: create } as unknown as EventKitBridge;
    const draft = {accountId:"mac", calendarId:"cal", title:"A", start:event.start, end:event.end, allDay:false, idempotencyKey:"unresolved"};
    await expect(createEventKitCalendarProvider(bridge, db as never).createEvent(calendar, draft)).rejects.toThrow("неизвестен");
    await expect(createEventKitCalendarProvider(bridge, db as never).createEvent(calendar, draft)).rejects.toThrow("неизвестен");
    expect(create).toHaveBeenCalledTimes(1);
    db.close();
  });
  it("keeps an uncertain reservation after reopening the SQLite file", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const directory = mkdtempSync(join(tmpdir(), "eventkit-create-"));
    const file = join(directory, "store.sqlite");
    try {
      const create = vi.fn().mockRejectedValue(new Error("lost"));
      const bridge = { findMeetingEvent: vi.fn().mockResolvedValue(null), createEvent: create } as unknown as EventKitBridge;
      const draft = {accountId:"mac", calendarId:"cal", title:"A", start:event.start, end:event.end, allDay:false, idempotencyKey:"restart"};
      let db = new DatabaseSync(file);
      await expect(createEventKitCalendarProvider(bridge, db as never).createEvent(calendar, draft)).rejects.toThrow("неизвестен");
      db.close();
      db = new DatabaseSync(file);
      await expect(createEventKitCalendarProvider(bridge, db as never).createEvent(calendar, draft)).rejects.toThrow("неизвестен");
      expect(create).toHaveBeenCalledTimes(1);
      db.close();
    } finally { rmSync(directory, {recursive:true, force:true}); }
  });
});
