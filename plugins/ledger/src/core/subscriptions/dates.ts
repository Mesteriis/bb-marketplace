// Calendar arithmetic of the subscriptions on ISO dates (`YYYY-MM-DD`), in UTC days.
import type { Period } from "./model.ts";

const dayMs = 86_400_000;
export const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / dayMs;
const fromNumber = (day: number) => new Date(day * dayMs).toISOString().slice(0, 10);
export const addDays = (date: string, days: number) => fromNumber(dayNumber(date) + days);
export const daysBetween = (from: string, to: string) => dayNumber(to) - dayNumber(from);

/** Months later; the day is pulled in to the month's last day (31 January + 1 month = 28 or 29 February). */
export function addMonths(date: string, months: number) {
  const [year, month, day] = date.split("-").map(Number);
  const index = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(index / 12);
  const targetMonth = index - targetYear * 12;
  const last = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonth + 1).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

/** Length, tolerance in days and average length of each period. */
export const periods: Record<Period, { tolerance: number; average: number; minimum: number }> = {
  week: { tolerance: 1, average: 7, minimum: 4 },
  month: { tolerance: 4, average: 30.436875, minimum: 3 },
  quarter: { tolerance: 7, average: 91.310625, minimum: 3 },
  year: { tolerance: 10, average: 365.2425, minimum: 2 },
};

export function addPeriods(date: string, period: Period, count: number) {
  if (period === "week") return addDays(date, 7 * count);
  return addMonths(date, count * (period === "month" ? 1 : period === "quarter" ? 3 : 12));
}
