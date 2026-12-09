// The freezes of periods as «Периоды» read them — closed IRPF years (F5), filings (F6–F8, a provisional list too), the
// AEAT archive (F10), the quarters the owner closed without filing (the journal's active closes) — read synchronously,
// once, for the screen and for the period gate of the writers (K3c-1): one source of the state, never a second count.
import type { PeriodSources } from "../../../core/periods/state.ts";
import { activeKeys, nativeKey, type JournalEntry } from "../../../core/periods/journal.ts";
import { ledgerDay } from "../../../core/settlements/ledger-day.ts";
import { archiveDeclarations } from "../cashflow/source.ts";
import type { ImportDatabase } from "../import.ts";
import { closedYearsTable } from "../irpf/closed-years.ts";
import { filedPeriodsTable } from "../spain-tax/filed-periods.ts";
import { filings } from "../spain-tax/placed-sales.ts";
import { openPeriodJournal } from "./journal.ts";

const tableExists = (db: ImportDatabase, name: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const dayOf = (iso: string) => iso.slice(0, 10);

export function stateSources(db: ImportDatabase) {
  const closedYears: PeriodSources["closedYears"][number][] = [];
  const withView = new Set<number>();
  if (tableExists(db, closedYearsTable)) {
    for (const row of db.prepare(`SELECT year, at, json_extract(body, '$.reason') AS reason, json_type(body, '$.view') AS view FROM ${closedYearsTable} ORDER BY year`).all()) {
      const reason = String(row.reason);
      closedYears.push({ year: Number(row.year), reason: reason === "filed_100" || reason === "migration" ? reason : "closed", on: dayOf(String(row.at)) });
      if (row.view === "object") withView.add(Number(row.year));
    }
  }
  const filed: PeriodSources["filings"][number][] = filings(db).map(row => ({ model: row.model, year: row.year, quarter: row.quarter, provisional: row.provisional,
    on: row.record.filedOn ?? dayOf(row.record.at), amendments: row.amendments?.length ?? 0 }));
  if (tableExists(db, filedPeriodsTable)) {
    for (const row of db.prepare(`SELECT json_extract(body, '$.year') AS year, json_extract(body, '$.quarter') AS quarter, at FROM ${filedPeriodsTable} WHERE id LIKE '130:%' ORDER BY id`).all()) {
      filed.push({ model: "130", year: Number(row.year), quarter: Number(row.quarter), provisional: false, on: dayOf(String(row.at)), amendments: 0 });
    }
  }
  const models = new Set(["130", "303", "349", "100"] as const);
  const archive: PeriodSources["archive"][number][] = archiveDeclarations(db).flatMap(row => models.has(row.model as "100")
    ? [{ model: row.model as "130" | "303" | "349" | "100", year: row.year, quarter: row.model === "100" ? null : row.quarter }] : []);
  const entries = openPeriodJournal(db).all();
  const active = activeKeys(entries);
  const last = new Map<string, JournalEntry>();
  for (const entry of entries) last.set(entry.key, entry);
  const quarterCloses = [...active].filter(nativeKey).map(key => {
    const [, year, quarter] = key.split(":");
    // The day of the close as Ledger's day (Madrid), not UTC's: «закрыт владельцем ДД.ММ.ГГГГ» (the review of K3c-1, item 5).
    return { year: Number(year), quarter: Number(quarter), on: ledgerDay(last.get(key)!.at) };
  });
  return { closedYears, withView, filings: filed, archive, quarterCloses, entries, active, last };
}
