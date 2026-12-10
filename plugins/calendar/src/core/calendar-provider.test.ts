import { describe, expect, it } from "vitest";
import { eventOccurrenceId } from "./calendar-provider.ts";

describe("eventOccurrenceId", () => {
  it("keeps recurring instances distinct by their original start", () => {
    expect(eventOccurrenceId({ provider: "google", calendarId: "primary", eventId: "series", originalStart: "2026-12-10T09:00:00+01:00" }))
      .toBe("google:primary:series:2026-12-10T09:00:00+01:00");
  });
});
