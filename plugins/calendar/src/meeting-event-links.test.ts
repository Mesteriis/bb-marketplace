import { it, expect } from "vitest";
import { attachMeetingLinks } from "./meeting-event-links";
it("сохраняет все связанные встречи одного события", async () => {
  const event = {
    provider: "google" as const,
    accountId: "a",
    calendarId: "c",
    id: "e",
    start: "2026-01-01",
    end: "2026-01-02",
    allDay: true,
    title: "План",
  };
  const result = await attachMeetingLinks([event], async () => [
    { meetingId: "m1" },
    { meetingId: "m2" },
  ]);
  expect(result[0].meetingIds).toEqual(["m1", "m2"]);
});
