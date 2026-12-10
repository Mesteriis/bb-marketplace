import type { CalendarEvent, CalendarRef } from "../core/calendar-provider";

const palette = ["#9fbaff", "#d4adff", "#83d5ae", "#f4bd80", "#ff9ba7", "#80d9df", "#e7d980", "#b8c5a0"];

type Identity = Pick<CalendarRef, "accountId" | "calendarId"> &
  (Pick<CalendarRef, "source"> | Pick<CalendarEvent, "provider">);

export function calendarColor(calendar: Identity): string {
  const provider = "source" in calendar ? calendar.source : calendar.provider;
  const identity = JSON.stringify([provider, calendar.accountId, calendar.calendarId]);
  let hash = 2166136261;
  for (const char of identity) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return palette[(hash >>> 0) % palette.length];
}
