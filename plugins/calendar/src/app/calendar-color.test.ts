import { expect, it } from "vitest";
import { assignCalendarColors } from "./calendar-color";

const calendars = Array.from({ length: 13 }, (_, i) => ({
  source: i < 7 ? "eventkit" as const : "google" as const,
  accountId: "test",
  calendarId: String(i),
}));

it("различает тринадцать подключённых календарей и сохраняет цвета при перестановке", () => {
  const first = assignCalendarColors(calendars);
  const reverse = assignCalendarColors([...calendars].reverse());
  expect(new Set(calendars.map(first)).size).toBe(13);
  expect(calendars.map(reverse)).toEqual(calendars.map(first));
});

it("даёт событию и его источнику один цвет", () => {
  const color = assignCalendarColors(calendars);
  expect(color({ provider: "google", accountId: "test", calendarId: "8" })).toBe(color(calendars[8]));
});
