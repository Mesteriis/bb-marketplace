// K3c-1, dry mode (the owner's question 6, preliminary): a new time zone of the business moves the day of every recorded
// moment; a moment whose month changes and whose day (the old or the new) is in a closed or filed quarter is what K3c
// would refuse. One line for the change, with the count and the first moved entry. Reads the time entries only.
import { dayState } from "../../../core/periods/gate.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { dayText } from "../../../core/spain-tax/text.ts";
import type { ImportDatabase } from "../import.ts";
import { noteLine } from "./dry.ts";
import { stateSources } from "./state-sources.ts";

const has = (db: ImportDatabase, name: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

export function noteZoneChange(db: ImportDatabase, document: string, from: string, to: string) {
  try {
    if (from === to) return 0;
    const moments: Date[] = [];
    if (has(db, "ledger_time_entries")) {
      for (const row of db.prepare("SELECT json_extract(payload, '$.startedAt') AS at FROM ledger_time_entries").all()) if (typeof row.at === "string") moments.push(new Date(row.at));
    }
    if (has(db, "imported_worklogs")) {
      for (const row of db.prepare("SELECT started_at AS at FROM imported_worklogs WHERE deleted = 0 AND started_at IS NOT NULL").all()) moments.push(new Date(Number(row.at) * 1000));
    }
    const sources = stateSources(db);
    const moved = moments.filter(moment => Number.isFinite(moment.getTime())).map(moment => ({ was: civilDay(moment, from), now: civilDay(moment, to) }))
      .filter(row => row.was.slice(0, 7) !== row.now.slice(0, 7) && (dayState(sources, row.was) !== "open" || dayState(sources, row.now) !== "open"))
      .sort((a, b) => a.was.localeCompare(b.was));
    if (!moved.length) return 0;
    const first = moved[0];
    const state = dayState(sources, first.was) !== "open" ? dayState(sources, first.was) : dayState(sources, first.now);
    return noteLine(db, { action: "business.timezone", document, day: first.was, period: `${first.was.slice(0, 4)} год`,
      state: state === "open" ? "closed" : state, path: "Решение владельца",
      text: `Смена часового пояса ${from} → ${to} переносит ${moved.length} ${moved.length === 1 ? "запись" : "записей"} времени в другой месяц закрытого или поданного периода (первая: ${dayText(first.was)} → ${dayText(first.now)}). K3c отказал бы. Правило предварительное: ждёт решения владельца.` });
  } catch {
    return 0;
  }
}
