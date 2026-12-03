/**
 * Which reporting periods a year in the context bar shows. The chosen year is shown whole; with the current year
 * chosen, the previous year stays in view while it still has something open, so in January its 4T is right there.
 */

interface Deadline { forecastId: string; period: { through: string }; deadline: { dueOn: string } }

// A period with no forecast yet stays open for three months after it ends: the longest AEAT filing window is a month.
function monthsBefore(day: string, months: number) {
  const [year, month] = day.split("-").map(Number);
  const index = year * 12 + month - 1 - months;
  return `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, "0")}${day.slice(7)}`;
}

/**
 * Tax planning: the periods to choose from and the deadlines table. A deadline is open while its day has not passed or
 * its reminder is overdue; the table lists every open deadline, whatever year is chosen.
 */
export function taxPlanningView<T extends Deadline>({ dates, year, today, entries, overdue }: {
  dates: readonly string[]; year: number; today: string; entries: readonly T[]; overdue: readonly string[];
}) {
  const late = new Set(overdue);
  const open = (entry: T) => entry.deadline.dueOn >= today || late.has(entry.forecastId);
  const deadlines = entries.filter(open).sort((a, b) => a.deadline.dueOn.localeCompare(b.deadline.dueOn));
  const previous = year === Number(today.slice(0, 4)) ? dates.filter(date => {
    if (!date.startsWith(`${year - 1}-`)) return false;
    const own = entries.filter(entry => entry.period.through === date);
    return own.length ? own.some(open) : date >= monthsBefore(today, 3);
  }) : [];
  const periods = [...new Set([...previous, ...dates.filter(date => date.startsWith(`${year}-`))])].sort();
  return { periods, deadlines };
}

/** AEAT archive: the chosen year's periods and, with the current year chosen, the previous year's not yet closed. */
export function openArchivePeriods<T extends { id: string; year: number }>({ periods, year, today, closed }: {
  periods: readonly T[]; year: number; today: string; closed: readonly string[];
}) {
  const done = new Set(closed);
  const current = year === Number(today.slice(0, 4));
  return periods.filter(row => row.year === year || (current && row.year === year - 1 && !done.has(row.id)))
    .sort((a, b) => a.year - b.year);
}
