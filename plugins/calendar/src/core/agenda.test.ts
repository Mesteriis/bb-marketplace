import { expect, it } from "vitest";
import { aggregateAgenda } from "./agenda.ts";
import { eventKey } from "./event-linking.ts";
import type { CalendarEvent, CalendarRef } from "./calendar-provider.ts";

it("shows one card for a confirmed mirror, preserves both event identities and one selected write route", () => {
  const google: CalendarRef = { source: "google", accountId: "g", calendarId: "one", name: "G", canRead: true, canWrite: true };
  const mac: CalendarRef = { source: "eventkit", accountId: "m", calendarId: "two", name: "M", canRead: true, canWrite: true };
  const a: CalendarEvent = { provider: "google", accountId: "g", calendarId: "one", id: "event-g", iCalUID: "uid", originalStart: "2026-01-01T10:00:00Z", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A" };
  const b: CalendarEvent = { ...a, provider: "eventkit", accountId: "m", calendarId: "two", id: "event-m" };
  const link = { left: google, right: mac };
  const result = aggregateAgenda([a, b], [google, mac], [link], { [[eventKey(a), eventKey(b)].sort()[0]]: eventKey(b) });
  expect(result.cards).toHaveLength(1);
  expect(result.cards[0].events.map((event) => event.id)).toEqual(["event-g", "event-m"]);
  expect(result.cards[0].writeRoute?.calendarId).toBe("two");
  expect(result.cards[0].writeEvent?.id).toBe("event-m");
  expect(aggregateAgenda([a, b], [google, { ...mac, canWrite: false }], [link], { [result.cards[0].key]: eventKey(b) }).cards[0].writeRoute).toBeNull();
  expect(aggregateAgenda([b, a], [google, mac], [link]).cards[0].key).toBe(result.cards[0].key);
});

it("hides unreadable calendars and keeps unconfirmed mirrors separate", () => {
  const g: CalendarRef = { source: "google", accountId: "g", calendarId: "one", name: "G", canRead: true, canWrite: false };
  const m: CalendarRef = { source: "eventkit", accountId: "m", calendarId: "two", name: "M", canRead: true, canWrite: false };
  const a: CalendarEvent = { provider: "google", accountId: "g", calendarId: "one", id: "a", iCalUID: "uid", start: "2026-01-01", end: "2026-01-02", allDay: true, title: "A" };
  const b: CalendarEvent = { ...a, provider: "eventkit", accountId: "m", calendarId: "two", id: "b" };
  expect(aggregateAgenda([a, b], [g, m], []).cards).toHaveLength(2);
  expect(aggregateAgenda([a, b], [g, { ...m, canRead: false }], []).cards).toHaveLength(1);
  expect(aggregateAgenda([a, b], [g, m], []).ambiguous).toHaveLength(1);
  expect(aggregateAgenda([a], [g], []).cards[0].writeRoute).toBeNull();
});

it("offers unlinked cross-source calendars even when both calendars have no events", () => {
  const google: CalendarRef = { source: "google", accountId: "g", calendarId: "one", name: "G", canRead: true, canWrite: true };
  const mac: CalendarRef = { source: "eventkit", accountId: "m", calendarId: "two", name: "M", canRead: true, canWrite: true };
  expect(aggregateAgenda([], [google, mac], []).calendarCandidates).toEqual([{ left: google, right: mac }]);
  expect(aggregateAgenda([], [google, mac], [{ left: google, right: mac }]).calendarCandidates).toEqual([]);
  expect(aggregateAgenda([], [google, mac], [], {}, [], [{ left: google, right: mac }]).calendarCandidates).toEqual([]);
});

it("keeps distinct same-title events while hiding an unmatchable mirror when the primary is complete", () => {
  const g: CalendarRef = { source: "google", accountId: "g", calendarId: "g", name: "G", canRead: true, canWrite: true };
  const m: CalendarRef = { source: "eventkit", accountId: "m", calendarId: "m", name: "M", canRead: true, canWrite: true };
  const base: CalendarEvent = { provider: "google", accountId: "g", calendarId: "g", id: "1", start: "2026-01-01T10:00:00Z", end: "2026-01-01T11:00:00Z", allDay: false, title: "A" };
  const events: CalendarEvent[] = [base, { ...base, id: "2" }, { ...base, provider: "eventkit", accountId: "m", calendarId: "m", id: "mac" }];
  const result = aggregateAgenda(events, [g, m], [{ left: g, right: m }], {}, [], [], [g, m]);
  expect(result.cards.map((card) => card.events[0].id)).toEqual(["1", "2"]);
  expect(result.unmatchedEvents.map((event) => event.id)).toEqual(["mac"]);
  expect(result.unmatched.map((item) => item.status)).toEqual(["awaiting-mirror"]);
  const fallback = aggregateAgenda(events, [g, m], [{ left: g, right: m }], {}, [{ source: "google", message: "unavailable" }], [], [m]);
  expect(fallback.cards.map((card) => card.events[0].id)).toEqual(["mac"]);
});

it("marks unshown events differently for missing and incomplete snapshots", () => {
  const g: CalendarRef = { source: "google", accountId: "g", calendarId: "g", name: "G", canRead: true, canWrite: true };
  const m: CalendarRef = { source: "eventkit", accountId: "m", calendarId: "m", name: "M", canRead: true, canWrite: true };
  const event: CalendarEvent = { provider: "eventkit", accountId: "m", calendarId: "m", id: "mac", start: "2026-01-01", end: "2026-01-02", allDay: true, title: "A" };
  const links = [{ left: g, right: m }];
  const absent = aggregateAgenda([event], [g, m], links, {}, [], [], [], [{ calendar: g, status: "absent" }, { calendar: m, status: "absent" }]);
  const partial = aggregateAgenda([event], [g, m], links, {}, [], [], [], [{ calendar: g, status: "absent" }, { calendar: m, status: "partial" }]);
  expect(absent.unmatched[0].status).toBe("snapshot-absent");
  expect(partial.unmatched[0].status).toBe("snapshot-incomplete");
});

it("shows a uniquely matching call recording with its scheduled meeting, preserving the scheduled write target", () => {
  const g: CalendarRef = {source:"google", accountId:"g", calendarId:"g", name:"Work", canRead:true, canWrite:true};
  const m: CalendarRef = {...g, source:"eventkit", calendarId:"m"};
  const a: CalendarEvent = {provider:"google", accountId:"g", calendarId:"g", id:"scheduled", title:"Design review", start:"2026-01-01T10:00:00Z", end:"2026-01-01T11:00:00Z", allDay:false};
  const r: CalendarEvent = {...a, provider:"eventkit",calendarId:"m",id:"recorded",meetingId:"call",start:"2026-01-01T10:07:00Z",end:"2026-01-01T10:45:00Z"};
  const cards = (events: CalendarEvent[]) => aggregateAgenda(events,[g,m],[]).cards;
  expect(cards([r,a]).map(c=>[c.displayEvent.id,c.writeEvent?.id,c.recordings?.map(x=>x.id)])).toEqual([["scheduled","scheduled",["recorded"]]]);
  expect(cards([r,a,{...a,id:"other"}])).toHaveLength(3);
  expect(cards([r,{...a,title:"Budget"}])).toHaveLength(2);
  expect(cards([r,{...a,end:r.start}])).toHaveLength(2);
  expect(cards([r])).toHaveLength(1);
});
