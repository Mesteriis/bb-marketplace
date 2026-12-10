// K3d-6b, decision 2: a declaration of the same model and period as an earlier one in the AEAT archive (complementaria,
// sustitutiva) is a replacement. The first one's composition stays (the filed rows and lists are written once); the
// replacement is a tax journal entry, and «Периоды» name it until the owner checks it — the finding never closes itself.
import { spainJournalTable } from "../spain-tax/schema.ts";
import type { ImportDatabase } from "../import.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { periodName } from "../../../core/periods/journal.ts";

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

const periodOf = (row: Row) => row.code.endsWith("T") ? periodName(`${row.year}-Q${row.code[0]}`) : row.code === "0A" ? `${row.year} год` : `${row.code} ${row.year}`;

/** Every replacement in the archive, named — the owner checks the composition against it. */
export function replacementFindings(db: ImportDatabase): { period: string; text: string }[] {
  const rows = declarations(db);
  return rows.filter((row, index) => rows.slice(0, index).some(earlier => same(earlier, row))).map(row => ({ period: periodOf(row),
    text: `Декларация-замена Modelo ${row.model} за ${row.code} ${row.year} загружена ${civilDay(new Date(row.at), "Europe/Madrid").split("-").reverse().join(".")}: `
      + "состав квартала зафиксирован по первой декларации и не меняется — сверьте состав с заменой. Результат замены — то, что она добавляет (casilla 19 = 17 − 18)." }));
}
