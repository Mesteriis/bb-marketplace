export type BillingCalendar = {
  source: string;
  confirmed: boolean;
  days: Readonly<Record<string, boolean>>;
};

export function* calendarMonthDays(month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month.startsWith("0000-")) return;
  const day = new Date(`${month}-01T00:00:00Z`);
  let date = day.toISOString().slice(0, 10);
  while (date.startsWith(`${month}-`)) {
    yield { date, weekday: day.getUTCDay() };
    day.setUTCDate(day.getUTCDate() + 1);
    date = day.toISOString().slice(0, 10);
  }
}

/** Days in the Moscow calendar month, explicitly marked as working or non-working. */
export function lastWorkingDate(month: string, calendar: BillingCalendar | null | undefined): string | undefined {
  if (
    calendar?.confirmed !== true || typeof calendar.source !== "string" || !calendar.source.trim() ||
    !calendar.days || typeof calendar.days !== "object"
  ) {
    return;
  }

  let lastWorkingDay: string | undefined;
  for (const { date } of calendarMonthDays(month)) {
    const working = calendar.days[date];
    if (!Object.hasOwn(calendar.days, date) || typeof working !== "boolean") return;
    if (working) lastWorkingDay = date;
  }
  return lastWorkingDay;
}
