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
});
