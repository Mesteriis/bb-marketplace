// A moment as the owner reads a clock: «сегодня в 14:00», «вчера в 22:05», «05.12.2026 в 09:00» — in local time.
import { formatDay } from "./dates.ts";

/** The day and `чч:мм` of a moment; the screens' own is the browser's local time, a test's is fixed. */
export type LocalClock = (iso: string) => { day: string; time: string };
const pad = (part: number) => String(part).padStart(2, "0");
export const localClock: LocalClock = iso => {
  const date = new Date(iso);
  return { day: `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`, time: `${pad(date.getHours())}:${pad(date.getMinutes())}` };
};

const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** `iso` as seen from `now`. */
export function momentText(iso: string, now: string, clock: LocalClock = localClock): string {
  const at = clock(iso), today = clock(now).day;
  return `${at.day === today ? "сегодня" : at.day === dayBefore(today) ? "вчера" : formatDay(at.day)} в ${at.time}`;
}
