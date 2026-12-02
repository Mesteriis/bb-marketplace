import type { z } from "zod";
import { periodFor } from "../tax-forecast/calendar.ts";
import type { Period } from "../tax-forecast/index.ts";
import { calendarEntry, notice, type Profile, type SavedForecast } from "./model.ts";

export type CalendarEntry = z.infer<typeof calendarEntry>;
type Notice = z.infer<typeof notice>;

export function nominalPeriod(profile: Profile, on: string): Period {
  const { regime } = profile;
  const cadence = "cadence" in regime ? regime.cadence
    : regime.rule === "vat-group" ? "monthly"
    : regime.rule === "vat-annual" || regime.rule === "irpf-annual" ? "annual"
    : "quarterly";
  return periodFor(Number(on.slice(0, 4)), Number(on.slice(5, 7)), cadence);
}

export function obligationKey(record: SavedForecast): string {
  const { profile, selection } = record;
  const period = nominalPeriod(profile, selection.on);
  const advance = selection.component === "advance" ? selection.on.slice(0, 7) : "";
  return [selection.taxpayerId, profile.regime.rule, period.from, period.through, advance].join(":");
}

export function calendarFor(versions: readonly SavedForecast[]): CalendarEntry[] {
  const calendar = new Map<string, CalendarEntry>();
  for (const record of versions) {
    const { id, checkedOn, result } = record;
    const { basis, applicability, period, deadline, forms, rule } = result;
    if (basis.kind !== "confirmed") continue;
    const key = obligationKey(record);
    if (deadline && period && applicability !== "not-applicable") {
      calendar.set(key, { forecastId: id, period, forms, deadline, sources: rule.sources, checkedOn, version: rule.version });
    } else calendar.delete(key);
  }
  return [...calendar.values()].sort((first, second) => first.deadline.dueOn.localeCompare(second.deadline.dueOn));
}

export function noticesFor(calendar: readonly CalendarEntry[], today: string): Notice[] {
  const horizon = new Date(today + "T00:00:00Z");
  horizon.setUTCDate(horizon.getUTCDate() + 14);
  const through = horizon.toISOString().slice(0, 10);
  return calendar.flatMap(({ forecastId, period, forms, deadline }) => {
    const dates: { kind: Notice["kind"]; dueOn: string; forms: readonly string[] }[] = [
      { kind: deadline.event, dueOn: deadline.dueOn, forms },
    ];
    if (deadline.debitBy) {
      dates.push({ kind: "direct-debit", dueOn: deadline.debitBy, forms: forms.filter(form => form !== "322") });
    }
    return dates.filter(event => event.dueOn <= through).map(event => ({
      ...event,
      id: [period.from, period.through, event.kind, event.dueOn, ...event.forms].join(":"),
      forecastId,
      certainty: deadline.status,
      status: event.dueOn < today ? "overdue" as const : "upcoming" as const,
    }));
  }).sort((first, second) => first.dueOn.localeCompare(second.dueOn));
}

export function archivePeriodCode(period: CalendarEntry["period"]): string {
  const firstMonth = Number(period.from.slice(5, 7));
  const lastMonth = Number(period.through.slice(5, 7));
  if (firstMonth === lastMonth) return period.from.slice(5, 7);
  return lastMonth - firstMonth === 2 ? `${lastMonth / 3}T` : "0A";
}
