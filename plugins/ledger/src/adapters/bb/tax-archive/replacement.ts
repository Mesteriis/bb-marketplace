// K3d-6b, decision 2: a declaration of the same model and period as an earlier one in the AEAT archive (complementaria,
// sustitutiva) is a replacement. The first one's composition stays (the filed rows and lists are written once); the
// replacement is a tax journal entry, and «Периоды» name it at its period as a note for the reconciliation (review of move 1:
// no finding of the guard — it would stay red for every complementaria; the owner's «сверено» is deferred).
import { spainJournalTable } from "../spain-tax/schema.ts";
import type { ImportDatabase } from "../import.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { loadedEarly } from "../../../core/tax-archive/model.ts";

const action = "taxArchive.replacement";
type Row = { id: string; model: string; year: number; code: string; at: string };

function declarations(db: ImportDatabase): Row[] {
  return db.prepare(`SELECT d.id AS id, json_extract(d.body, '$.model') AS model, json_extract(p.body, '$.year') AS year,
      json_extract(p.body, '$.code') AS code, d.recorded_at AS at FROM ledger_tax_archive d
    JOIN ledger_tax_archive p ON p.id = d.period_id AND p.kind = 'period' WHERE d.kind = 'declaration' ORDER BY d.sequence`).all()
    .map(row => ({ id: String(row.id), model: String(row.model), year: Number(row.year), code: String(row.code), at: String(row.at) }));
}
const same = (a: Row, b: Row) => a.model === b.model && a.year === b.year && a.code === b.code;

/** Inside the archive's transaction, after the declaration is in: a replacement is journalled with the one it follows. */
export function recordReplacement(db: ImportDatabase, declarationId: string, actorId: string) {
  const rows = declarations(db);
  const own = rows.find(row => row.id === declarationId);
  const first = own && rows.find(row => row.id !== own.id && same(row, own));
  if (!own || !first) return;
  db.prepare(`INSERT INTO ${spainJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`).run(actorId, new Date().toISOString(), action,
    JSON.stringify({ declarationId: own.id, replaces: first.id, model: own.model, year: own.year, code: own.code }));
}

/** The quarter of a period code (a month's — its quarter); `null` — the year (0A). */
const quarterOf = (code: string) => code === "0A" ? null : code.endsWith("T") ? Number(code[0]) : Math.ceil(Number(code.slice(-2)) / 3);
const madridDay = (at: string) => civilDay(new Date(at), "Europe/Madrid");

/**
 * The notes for the reconciliation of the archive's declarations, at their period: a replacement (the composition stays the
 * first one's) and a declaration an earlier build let in before its period ended (K3d-6b, decisions 2 and 3).
 */
export function archiveNotes(db: ImportDatabase): { year: number; quarter: number | null; text: string }[] {
  const rows = declarations(db);
  const replaced = rows.filter((row, index) => rows.slice(0, index).some(earlier => same(earlier, row))).map(row => ({ year: row.year, quarter: quarterOf(row.code),
    text: `Декларация-замена Modelo ${row.model} за ${row.code} ${row.year} загружена ${madridDay(row.at).split("-").reverse().join(".")}: `
      + "состав квартала зафиксирован по первой декларации и не меняется — "
      // AEAT, model 130: casilla 19 = 17 − 18 (18 — the earlier results); 303 and 349 replace otherwise — a question to the accountant.
      + (row.model === "130" ? "сверьте состав с заменой. Результат замены — то, что она добавляет (casilla 19 = 17 − 18)." : "сверьте состав с заменой по поданной форме.") }));
  const early = rows.flatMap(row => {
    const text = loadedEarly({ model: row.model, year: row.year, code: row.code, loadedOn: madridDay(row.at) });
    return text ? [{ year: row.year, quarter: quarterOf(row.code), text }] : [];
  });
  return [...early, ...replaced];
}
