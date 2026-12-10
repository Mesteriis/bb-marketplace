import type { CalendarEvent, CalendarRef } from "../core/calendar-provider";

type Identity = Pick<CalendarRef, "accountId" | "calendarId"> &
  (Pick<CalendarRef, "source"> | Pick<CalendarEvent, "provider">);

const palette = [
  "#4ca6ff", "#ff963d", "#42d699", "#e875f4", "#f7d33c", "#ff6578", "#3ed8ef",
  "#a591ff", "#a9d943", "#fa99bb", "#e9c29b", "#9eb5cf", "#4bb9ad",
];

function key(calendar: Identity): string {
  const provider = "source" in calendar ? calendar.source : calendar.provider;
  return JSON.stringify([provider, calendar.accountId, calendar.calendarId]);
}

export function assignCalendarColors(calendars: readonly Identity[]) {
  const keys = [...new Set(calendars.map(key))].sort();
  const colors = new Map(keys.map((id, index) => [
    id, palette[index] ?? `hsl(${(index * 137.508) % 360} 80% 68%)`,
  ]));
  return (calendar: Identity) => colors.get(key(calendar)) ?? "#b3bccb";
}
