// Calendar arithmetic of the subscriptions on ISO dates (`YYYY-MM-DD`), in UTC days.
import type { Period } from "./model.ts";

const dayMs = 86_400_000;
/** Days since 1970-01-01 of a civil date (Howard Hinnant's algorithm): integer arithmetic, no `Date` on the hot path. */
function civilDay(year: number, month: number, day: number) {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
}
const leap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
const monthDays = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const lastDay = (year: number, month: number) => month === 2 && leap(year) ? 29 : monthDays[month - 1];
const parts = (date: string) => [Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10))] as const;
// Charges share a few thousand dates at most: each is parsed once.
const numbers = new Map<string, number>();
export const dayNumber = (date: string) => {
  let found = numbers.get(date);
  if (found === undefined) {
    const [year, month, day] = parts(date);
    found = civilDay(year, month, day);
    if (numbers.size > 100_000) numbers.clear();
    numbers.set(date, found);
  }
  return found;
};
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

/** The day number of `addPeriods(date, period, count)`, without building the date text. */
export function periodsDay(date: string, period: Period, count: number) {
  const [year, month, day] = parts(date);
  if (period === "week") return civilDay(year, month, day) + 7 * count;
  const index = year * 12 + (month - 1) + count * (period === "month" ? 1 : period === "quarter" ? 3 : 12);
  const targetYear = Math.floor(index / 12);
  const targetMonth = index - targetYear * 12 + 1;
  return civilDay(targetYear, targetMonth, Math.min(day, lastDay(targetYear, targetMonth)));
}

/** The schedule of a date: `count` periods later as a day number, the date parsed once. */
export function scheduleOf(date: string, period: Period) {
  const [year, month, day] = parts(date);
  const start = civilDay(year, month, day);
  if (period === "week") return (count: number) => start + 7 * count;
  const base = year * 12 + (month - 1);
  const months = period === "month" ? 1 : period === "quarter" ? 3 : 12;
  return (count: number) => {
    const index = base + count * months;
    const targetYear = Math.floor(index / 12);
    const targetMonth = index - targetYear * 12 + 1;
    return civilDay(targetYear, targetMonth, Math.min(day, lastDay(targetYear, targetMonth)));
  };
}
