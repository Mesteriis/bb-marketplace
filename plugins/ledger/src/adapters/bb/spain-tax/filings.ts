// When each quarter's 303 and 349 was filed (review 2 of the K1 audit, 1): the date of the declaration's document in the
// AEAT archive — the earliest when the quarter has several. A correction made by that day is in the filed form, one
// made after it is not; a filing without a date is not guessed.
import type { ImportDatabase } from "../import.ts";

/**
 * `undefined` — the quarter's model is not filed; otherwise the filing day (`null` — not known) and when the filing was
 * written into Ledger (`at`), which orders it against a correction of the same day.
 */
export type Filing = { on: string | null; at: string };
export type FiledOn = (model: "303" | "349", year: number, quarter: number) => Filing | undefined;

export function filingDays(db: ImportDatabase): FiledOn {
  const days = new Map<string, Filing>();
  if (db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_tax_archive'").get()) {
    for (const row of db.prepare(`SELECT json_extract(d.body, '$.model') AS model, json_extract(per.body, '$.year') AS year,
        json_extract(per.body, '$.code') AS code, json_extract(doc.body, '$.issuedOn') AS filed, d.recorded_at AS at
      FROM ledger_tax_archive d JOIN ledger_tax_archive per ON per.id = d.period_id AND per.kind = 'period'
      LEFT JOIN ledger_tax_archive doc ON doc.id = json_extract(d.body, '$.documentId')
      WHERE d.kind = 'declaration'`).all()) {
      if (!/^[1-4]T$/u.test(String(row.code))) continue;
      const key = `${String(row.model)}:${Number(row.year)}:${String(row.code)[0]}`;
      const filing = { on: typeof row.filed === "string" ? row.filed : null, at: String(row.at) };
      const known = days.get(key);
      // The earliest known filing; a declaration without a date leaves the quarter undated only when none has one.
      if (!known || (filing.on !== null && (known.on === null || filing.on < known.on || (filing.on === known.on && filing.at < known.at)))) days.set(key, filing);
    }
  }
  return (model, year, quarter) => days.get(`${model}:${year}:${quarter}`);
}

/** The warning on a quarter filed without a date. */
export function undatedFiling(model: "303" | "349", year: number, quarter: number) {
  return `${model} за ${["I", "II", "III", "IV"][quarter - 1]} квартал ${year} отмечена поданной без даты подачи: Ledger не знает, вошли ли в неё `
    + "исправления, сделанные позже квартала, и относит их к периоду исправления — укажите дату документа в архиве AEAT.";
}
