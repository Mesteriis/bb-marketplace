import { describe, expect, it } from "vitest";
import { deduplicateEvents, eventKey, selectWriteRoute } from "./event-linking.ts";
import type { CalendarEvent } from "./calendar-provider.ts";

const event = (provider: "google" | "eventkit", id: string, patch: Partial<CalendarEvent> = {}): CalendarEvent => ({ provider, accountId: "acct", calendarId: provider === "google" ? "g" : "mac", id, start: "2026-12-10T09:00:00+01:00", end: "2026-12-10T10:00:00+01:00", allDay: false, title: "Planning", ...patch });
describe("calendar event linking", () => {
  it("groups equivalent events across providers without merging different occurrences", () => {
    const first = event("google", "1", { iCalUID: "uid", originalStart: "2026-12-10T09:00:00+01:00" });
    const mirror = event("eventkit", "2", { iCalUID: "uid", originalStart: "2026-12-10T09:00:00+01:00" });
    const result = deduplicateEvents([first, mirror, event("google", "1", { iCalUID: "uid", originalStart: "2026-12-11T09:00:00+01:00" })], [{ left: eventKey(first), right: eventKey(mirror) }]);
    expect(result.groups.map((group) => group.length)).toEqual([2, 1]);
  });
  it("refuses an unavailable or read-only write route", () => {
    expect(() => selectWriteRoute([{ source: "google", accountId: "acct", calendarId: "g", name: "G", canRead: true, canWrite: false }], { provider: "google", accountId: "acct", calendarId: "g" })).toThrow("read-only");
  });
  it("does not collapse lookalike events across accounts or unrelated calendars", () => {
    const result = deduplicateEvents([
      event("google", "1", { iCalUID: "same", title: "Review" }),
      event("google", "2", { iCalUID: "same", title: "Review", accountId: "other" }),
      event("eventkit", "3", { iCalUID: "same", title: "Review" }),
      event("google", "4", { title: "Review" }),
    ]);
    expect(result.groups.map((group) => group.length)).toEqual([1, 1, 1, 1]);
    expect(eventKey(event("google", "1"))).not.toBe(eventKey(event("google", "1", { accountId: "other" })));
  });
  it("merges matching occurrences only for explicitly linked calendars", () => {
    const a = event("google", "g1", { iCalUID: "uid", originalStart: "2026-12-10T09:00:00+01:00" });
    const b = event("eventkit", "m1", { iCalUID: "uid", originalStart: "2026-12-10T09:00:00+01:00" });
    const result = deduplicateEvents([a, b], [], [{ left: { source: "google", accountId: "acct", calendarId: "g" }, right: { source: "eventkit", accountId: "acct", calendarId: "mac" } }]);
    expect(result.groups.map((group) => group.length)).toEqual([2]);
  });
  it("matches timed occurrences by instant but keeps all-day dates literal", () => {
    const a = event("google", "1", { iCalUID: "uid", originalStart: "2026-01-10T10:00:00+01:00" });
    const b = event("eventkit", "2", { iCalUID: "uid", originalStart: "2026-01-10T09:00:00Z" });
    const linked = [{ left: { source: "google" as const, accountId: "acct", calendarId: "g" }, right: { source: "eventkit" as const, accountId: "acct", calendarId: "mac" } }];
    expect(deduplicateEvents([a, b], [], linked).groups).toHaveLength(1);
    expect(eventKey(a)).toBe(eventKey({ ...a, originalStart: "2026-01-10T09:00:00Z" }));
    expect(deduplicateEvents([{ ...a, allDay: true, originalStart: "2026-01-10" }, { ...b, allDay: true, originalStart: "2026-01-11" }], [], linked).groups).toHaveLength(2);
  });
  it("keeps existing manual links written with the original occurrence spelling", () => {
    const a = event("google", "1", { originalStart: "2026-01-10T10:00:00+01:00" });
    const b = event("eventkit", "2", { originalStart: "2026-01-10T09:00:00Z" });
    const legacy = (e: typeof a) => JSON.stringify([e.provider, e.accountId, e.calendarId, e.id, e.originalStart]);
    expect(deduplicateEvents([a, b], [{ left: legacy(a), right: legacy(b) }]).groups).toHaveLength(1);
  });
});
