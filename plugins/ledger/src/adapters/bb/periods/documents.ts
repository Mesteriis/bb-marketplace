// K3 tails (the K3a review, findings 1–2): the freezes of documents and dates, read from their own stores for «Периоды» —
// an issued invoice (F3: its number, lines and parties never change; a correction is a new document), a filing's result
// (F9), an asset's frozen write-off (F11, as the journal keeps it), the posted books (F12), a cash count (an operation
// dated before it needs the count again). None closes a period: they are told in `frozen` and raise no state, and the
// period journal does not get them (it holds the freezes of periods). Reading only; a missing table is no data.
import type { PeriodSources } from "../../../core/periods/state.ts";
import { dayText, euro } from "../../../core/spain-tax/text.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { archiveDeclarations } from "../cashflow/source.ts";
import type { ImportDatabase } from "../import.ts";
import { currentFreezes } from "./journal.ts";

type Document = NonNullable<PeriodSources["documents"]>[number];
const has = (db: ImportDatabase, name: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const quarterOf = (day: string) => Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1;
const later = (a: string | null, b: string) => a && a > b ? a : b;

/** The freezes of documents and dates by their period. */
export function documentFreezes(db: ImportDatabase, timeZone: string): Document[] {
  // A moment's day in Ledger's time zone, as every day of Ledger (the review of 6217464e); the stored days are days already.
  const dayOf = (at: unknown) => civilDay(new Date(String(at)), timeZone);
  const result: Document[] = [];
  const byQuarter = new Map<string, { year: number; quarter: number; count: number; on: string | null }>();
  const count = (map: typeof byQuarter, day: string, on: string) => {
    const key = `${day.slice(0, 4)}:${quarterOf(day)}`;
    const row = map.get(key) ?? { year: Number(day.slice(0, 4)), quarter: quarterOf(day), count: 0, on: null };
    map.set(key, { ...row, count: row.count + 1, on: later(row.on, on) });
  };
  // F3: the issued invoices of a quarter by their day of issue.
  if (has(db, "ledger_invoices")) {
    for (const row of db.prepare("SELECT json_extract(body, '$.fields.issuedOn') AS day FROM ledger_invoices WHERE state = 'issued'").all()) {
      if (typeof row.day === "string") count(byQuarter, row.day, row.day);
    }
  }
  for (const row of [...byQuarter.values()].sort((a, b) => a.year - b.year || a.quarter - b.quarter)) result.push({ kind: "invoices", year: row.year,
    quarter: row.quarter, month: null, label: `Счета выставлены: ${row.count} — номер, строки и стороны не правятся; исправление — новым документом`, on: row.on });
  // F9: the result of a filing the owner entered (it can be entered again — the declaration stays).
  if (has(db, "ledger_spain_tax_filed")) {
    const declarations = new Map(archiveDeclarations(db).map(row => [row.id, row]));
    for (const row of db.prepare("SELECT declaration_id AS id, json_extract(body, '$.resultMinor') AS result, at FROM ledger_spain_tax_filed ORDER BY declaration_id").all()) {
      const declaration = declarations.get(String(row.id));
      if (!declaration || row.result === null || row.result === undefined) continue;
      result.push({ kind: "filing_result", year: declaration.year, quarter: declaration.model === "100" ? null : declaration.quarter, month: null,
        label: `Модель ${declaration.model}: результат подачи внесён — ${euro(String(row.result))}`, on: dayOf(row.at) });
    }
  }
  // F12: the entries posted to the books of a quarter.
  if (has(db, "ledger_books_entries")) {
    const books = new Map<string, { year: number; quarter: number; count: number; on: string | null }>();
    for (const row of db.prepare("SELECT json_extract(body, '$.period.year') AS year, json_extract(body, '$.period.quarter') AS quarter, at FROM ledger_books_entries").all()) {
      const key = `${Number(row.year)}:${Number(row.quarter)}`;
      const own = books.get(key) ?? { year: Number(row.year), quarter: Number(row.quarter), count: 0, on: null };
      books.set(key, { ...own, count: own.count + 1, on: later(own.on, dayOf(row.at)) });
    }
    for (const row of [...books.values()].sort((a, b) => a.year - b.year || a.quarter - b.quarter)) result.push({ kind: "books", year: row.year, quarter: row.quarter,
      month: null, label: `Книги: проведено записей ${row.count}`, on: row.on });
  }
  // F11: the write-offs the journal keeps, in the year of their asset.
  for (const row of currentFreezes(db).filter(item => item.key.startsWith("write_off:"))) result.push({ kind: "write_off", year: Number(row.period), quarter: null,
    month: null, label: row.label, on: row.on });
  // A cash count: the wallet's operations dated before it are changed only by counting again.
  if (has(db, "ledger_cash_counts")) {
    for (const row of db.prepare("SELECT on_date AS day, json_extract(body, '$.currency') AS currency FROM ledger_cash_counts ORDER BY on_date, wallet").all()) {
      const day = String(row.day);
      result.push({ kind: "cash_count", year: Number(day.slice(0, 4)), quarter: quarterOf(day), month: day.slice(0, 7),
        label: `Сверка наличных ${row.currency ? `${String(row.currency)} ` : ""}на ${dayText(day)}: операции до этой даты — только с пересчётом сверки`, on: day });
    }
  }
  return result;
}

/** The years with documents: issued invoices and the posted books (with the pending documents the service adds). */
export function documentYears(db: ImportDatabase) {
  const years = new Set<number>();
  if (has(db, "ledger_invoices")) {
    for (const row of db.prepare("SELECT DISTINCT substr(json_extract(body, '$.fields.issuedOn'), 1, 4) AS year FROM ledger_invoices WHERE state = 'issued'").all()) {
      if (row.year) years.add(Number(row.year));
    }
  }
  if (has(db, "ledger_books_entries")) {
    for (const row of db.prepare("SELECT DISTINCT json_extract(body, '$.period.year') AS year FROM ledger_books_entries").all()) if (row.year) years.add(Number(row.year));
  }
  return [...years];
}
