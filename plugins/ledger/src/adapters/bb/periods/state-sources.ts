// The freezes of periods as «Периоды» read them — closed IRPF years (F5), filings (F6–F8, a provisional list too), the
// AEAT archive (F10), the quarters the owner closed without filing (the journal's active closes) — read synchronously,
// once, for the screen and for the period gate of the writers (K3c-1): one source of the state, never a second count.
import type { PeriodSources } from "../../../core/periods/state.ts";
import { activeKeys, nativeKey, type JournalEntry } from "../../../core/periods/journal.ts";
import { ledgerTimeZone } from "../../../core/settlements/ledger-day.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { archiveDeclarations } from "../cashflow/source.ts";
import type { ImportDatabase } from "../import.ts";
import { closedYearRows } from "../irpf/closed-years.ts";
import { filed130Quarters, openFiledPeriods } from "../spain-tax/filed-periods.ts";
import { compositionText, type CloseComposition, type IncomeRow } from "../../../core/periods/close-snapshot.ts";
import type { VatQuarterView } from "../../../core/spain-tax/contract.ts";
import { euro } from "../../../core/spain-tax/text.ts";
import { filings } from "../spain-tax/placed-sales.ts";
import { openPeriodJournal } from "./journal.ts";

const tableExists = (db: ImportDatabase, name: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const dayOf = (iso: string) => iso.slice(0, 10);

/**
 * Ledger's time zone as the server has it (the business card's, taken at the start like every day of Ledger): the writers
 * ask the gate without it at hand, so the server sets it once here. Until then — the accounting core's zone.
 */
let ledgerZone = ledgerTimeZone;
export function useLedgerZone(zone: string) {
  ledgerZone = zone;
}

export function stateSources(db: ImportDatabase) {
  // K3d-2: the closed years by the same function IRPF reads.
  const rows = closedYearRows(db);
  const closedYears: PeriodSources["closedYears"][number][] = rows.map(({ year, reason, on }) => ({ year, reason, on }));
  const withView = new Set(rows.flatMap(row => row.view ? [row.year] : []));
  const filed: PeriodSources["filings"][number][] = filings(db).map(row => ({ model: row.model, year: row.year, quarter: row.quarter, provisional: row.provisional,
    on: row.record.filedOn ?? dayOf(row.record.at), amendments: row.amendments?.length ?? 0 }));
  // K3d-3: the filed 130's quarters by the same function IRPF reads.
  for (const row of filed130Quarters(db)) filed.push({ model: "130", year: row.year, quarter: row.quarter, provisional: false, on: dayOf(row.at), amendments: 0 });
  const models = new Set(["130", "303", "349", "100"] as const);
  const archive: PeriodSources["archive"][number][] = archiveDeclarations(db).flatMap(row => models.has(row.model as "100")
    ? [{ model: row.model as "130" | "303" | "349" | "100", year: row.year, quarter: row.model === "100" ? null : row.quarter }] : []);
  const entries = openPeriodJournal(db).all();
  const active = activeKeys(entries);
  const last = new Map<string, JournalEntry>();
  for (const entry of entries) last.set(entry.key, entry);
  const quarterCloses = [...active].filter(nativeKey).map(key => {
    const [, year, quarter] = key.split(":");
    // The day of the close in Ledger's time zone, not UTC's: «закрыт владельцем ДД.ММ.ГГГГ» (K3c-1 review, item 5; r2: the
    // server's zone, not a fixed one).
    return { year: Number(year), quarter: Number(quarter), on: civilDay(new Date(last.get(key)!.at), ledgerZone) };
  });
  // K3c-3.1: the IRPF income criterion by year — the gate's «what 130 holds» follows it, as the target of 130 does.
  const criteria = tableExists(db, "ledger_irpf_years") ? db.prepare("SELECT year, json_extract(body, '$.incomeCriterion') AS criterion FROM ledger_irpf_years").all()
    .flatMap(row => row.criterion === "accrual" || row.criterion === "cash" ? [{ year: Number(row.year), criterion: row.criterion as "cash" | "accrual" }] : []) : [];
  // K3d-6b, decision 4: what each declaration of the archive fixed — its own rows (a filing the owner recorded says itself).
  const compositions: NonNullable<PeriodSources["compositions"]>[number][] = tableExists(db, "ledger_filed_periods")
    ? (["303", "349", "130"] as const).flatMap(model => openFiledPeriods(db).all(model)
      .filter(row => (row.reason === "declaration" || row.reason === "migration")
        && archive.some(item => item.model === model && item.year === row.year && item.quarter === row.quarter)).map(row => {
        const lines = compositionText({ vat: model === "303" ? row.value as VatQuarterView : { rows: [] } as unknown as VatQuarterView,
          deductions: model === "130" ? row.value as CloseComposition["deductions"] : [], income: model === "130" ? (row.income ?? []) as readonly IncomeRow[] : [] });
        const rows349 = model === "349" ? (row.value as VatQuarterView["form349"]).rows : [];
        const text = model === "303" ? lines[0].replace(/^Состав 303: /u, "") : model === "130" ? lines.slice(-2).map(line => line[0].toLowerCase() + line.slice(1)).join("; ")
          : `строк ${rows349.length}, база ${euro(String(rows349.reduce((sum, item) => sum + BigInt(item.baseMinor), 0n)))}`;
        return { model, year: row.year, quarter: row.quarter, on: civilDay(new Date(row.at), ledgerZone), migration: row.reason === "migration", text };
      })) : [];
  return { closedYears, withView, filings: filed, archive, compositions, quarterCloses, entries, active, last, criteria };
}
