// When the weekly watch runs and when a finding is urgent. The schedule ticks every hour; a run starts when the day
// and hour of the settings match in Madrid and no scheduled run started in that hour, so a changed setting needs no
// reload. A law entering into force within the threshold (0…N days) is pushed at once.
import type { Finding } from "./model.ts";

const zone = "Europe/Madrid";
const weekdays: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const format = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", hourCycle: "h23" });

function madrid(at: Date) {
  const parts = Object.fromEntries(format.formatToParts(at).map(part => [part.type, part.value]));
  return { weekday: weekdays[parts.weekday], hour: Number(parts.hour), slot: `${parts.year}-${parts.month}-${parts.day}T${parts.hour}` };
}

/** The civil day in Madrid. */
export function madridDay(at: Date) {
  const parts = Object.fromEntries(format.formatToParts(at).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function watchDue(settings: { weekday: number; hour: number }, now: Date, lastScheduledAt: string | null) {
  const current = madrid(now);
  if (current.weekday !== settings.weekday || current.hour !== settings.hour) return false;
  return !lastScheduledAt || madrid(new Date(lastScheduledAt)).slot !== current.slot;
}

export const daysUntil = (today: string, date: string) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);

/** A published norm or one in force whose effect starts in 0…threshold days. */
export function urgentPush(finding: Pick<Finding, "legal" | "effect">, today: string, threshold: number) {
  if (finding.legal.status !== "published" && finding.legal.status !== "in_force") return false;
  const days = daysUntil(today, finding.effect.from);
  return days >= 0 && days <= threshold;
}

/** The weekly search of opportunities: its own day and hour, the same rule as the watch. */
export const opportunityDue = (settings: { opportunityWeekday: number; opportunityHour: number }, now: Date, lastScheduledAt: string | null) =>
  watchDue({ weekday: settings.opportunityWeekday, hour: settings.opportunityHour }, now, lastScheduledAt);
