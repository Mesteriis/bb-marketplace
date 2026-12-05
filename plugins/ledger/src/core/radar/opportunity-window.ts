// «Фискальный радар» R3: the expected next window of a missed opportunity. A programme whose window of this period has
// closed comes with the window expected next — announced dates, or «usually September–October» read from last year.
// Thirty days before it is expected to open, the opportunity returns to the owner's queue to recheck its conditions and
// goes to the next search for a recheck; the urgent push «opens within N days» works for it too.
import type { Opportunity } from "./opportunity.ts";

/** How many days before the expected opening a missed opportunity returns to the queue. */
export const recheckLeadDays = 30;
/** An expected window without an end is rechecked this many days after it is expected to open, then missed again. */
export const openEndedRecheckDays = 90;
/** A closed window older than this, or an expected one further than this after it, is not plausible. */
export const plausibleMonths = 24;

export const recheckText = "окно скоро откроется: перепроверить условия";
export const estimatedText = "по прошлому году";

export type ExpectedWindow = NonNullable<Opportunity["nextWindow"]>;
type Windowed = Pick<Opportunity, "window" | "nextWindow">;

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** The same day `months` later (or earlier); a day the month lacks goes to its last day. */
export function addMonths(day: string, months: number) {
  const [year, month, date] = day.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date, last));
  return target.toISOString().slice(0, 10);
}
/** The last day the expected window is worth rechecking: its end, or 90 days after its start when it has none. */
export const expectedEnd = (next: ExpectedWindow) => next.until ?? addDays(next.from, openEndedRecheckDays);

/** The window of this period has closed, and the expected next one opens within `recheckLeadDays` (or is open) and is
 * not over. */
export function recheckDue(row: Windowed, today: string) {
  const next = row.nextWindow;
  if (row.window.until === null || row.window.until >= today || next === null) return false;
  return daysBetween(today, next.from) <= recheckLeadDays && expectedEnd(next) >= today;
}

/** The missed opportunities the next search rechecks: not decided, not snoozed by the owner till later, not followed by
 * a newer opportunity of the programme, and due. */
export function recheckList<T extends Pick<Opportunity, "id" | "previous" | "state" | "snoozedUntil" | "window" | "nextWindow">>(all: readonly T[], today: string): T[] {
  return all.filter(row => row.state !== "dismissed" && row.state !== "filed" && !(row.state === "snoozed" && row.snoozedUntil !== null && row.snoozedUntil > today)
    && !superseding(row, all) && recheckDue(row, today));
}

/** Accepted when its window had already closed and no next one is known: a one-off programme the owner missed. */
export const oneOffMissed = (row: Pick<Opportunity, "window" | "nextWindow" | "createdAt">) =>
  row.nextWindow === null && row.window.until !== null && row.window.until < row.createdAt.slice(0, 10);

/** The period the owner acts on today: while the expected window is due, the period moved by the years between the
 * windows («2026/2027» → «2027/2028»). */
export function currentPeriod(row: Pick<Opportunity, "period" | "window" | "nextWindow">, today: string) {
  if (!recheckDue(row, today)) return row.period;
  const shift = Number(row.nextWindow!.from.slice(0, 4)) - Number((row.window.from ?? row.window.until!).slice(0, 4));
  return row.period.replace(/\d{4}/gu, year => String(Number(year) + shift));
}

/** A newer opportunity of the same programme is already found: the old one's expected window is not rechecked. */
export const superseding = (row: Pick<Opportunity, "id">, all: readonly Pick<Opportunity, "previous">[]) => all.some(item => item.previous === row.id);

/** The window the owner acts on today: the expected next one while it is due, else the opportunity's own. */
export function currentWindow(row: Windowed, today: string): { from: string | null; until: string | null; estimated: boolean } {
  return recheckDue(row, today) ? { ...row.nextWindow! } : { ...row.window, estimated: false };
}

const months = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
const monthsSince = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const dayText = (day: string) => day.split("-").reverse().join(".");
const monthOf = (day: string) => Number(day.slice(5, 7)) - 1;

/** «с 15.09.2027 по 30.10.2027»; read from last year — months only: «сентябрь–октябрь 2027 (по прошлому году)». */
export function expectedWindowText(next: ExpectedWindow) {
  if (!next.estimated) return next.until ? `с ${dayText(next.from)} по ${dayText(next.until)}` : `с ${dayText(next.from)}`;
  const year = next.from.slice(0, 4);
  const mark = ` (${estimatedText})`;
  if (next.until === null) return `с ${monthsSince[monthOf(next.from)]} ${year}${mark}`;
  const untilYear = next.until.slice(0, 4);
  if (untilYear !== year) return `${months[monthOf(next.from)]} ${year} – ${months[monthOf(next.until)]} ${untilYear}${mark}`;
  const [first, last] = [months[monthOf(next.from)], months[monthOf(next.until)]];
  return `${first === last ? first : `${first}–${last}`} ${year}${mark}`;
}
