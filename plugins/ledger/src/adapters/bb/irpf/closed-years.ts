// What a closed IRPF year was counted from, written when it closed (the owner's «год закрыт» or a model 100 filed in the
// AEAT archive): the family questionnaire, the year's decisions (filing, withholdings, rate, Russia) and its residence,
// and — when the closing could count it — the model 100 estimate itself. Later edits of the questionnaire or of the data
// never reach a closed year; only the owner's «открыть год заново» drops the record.
import { z } from "zod";
import { familyStatus } from "../../../core/irpf/family.ts";
import { irpfYearSettings } from "../../../core/irpf/settings.ts";
import { taxResidence } from "../../../core/spain-tax/residence.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const closedYearsTable = "ledger_irpf_closed_years";
export const closedYearsTables = [closedYearsTable] as const;
export const closedYearsDdl = `
  CREATE TABLE IF NOT EXISTS ${closedYearsTable} (
    year INTEGER PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;`;

/** The rules a year closed with this version is counted by. */
export const closedYearRules = "2026-12";
export const closedYear = z.strictObject({
  year: z.int().min(2000).max(2100),
  /** When and why it was fixed. */
  at: z.iso.datetime(), reason: z.enum(["closed", "filed_100", "migration"]),
  inputs: z.strictObject({
    family: familyStatus.nullable(),
    settings: irpfYearSettings,
    /** The stored residence of the year; `null` — the default one. */
    residence: taxResidence.nullable(),
  }),
  /** The model 100 estimate as it was at the closing (the `irpf.annual` view); `null` — counted from the inputs above. */
  view: z.unknown().nullable(),
  /** The year's deductions as they were at the closing (the `irpf.deductions` view); absent — fixed with the estimate. */
  deductions: z.unknown().nullable().optional(),
  /** When the estimate and deductions above were counted (the day of the data they stand on); absent — at `at`. */
  viewAt: z.iso.datetime().optional(),
  /**
   * The rules the year is counted by: `2026-12` — those of the tax audit (the joint base takes the activity's loss, a
   * compensation received next year leaves the expense); absent — closed with an earlier version, counted by its rules.
   */
  rules: z.literal(closedYearRules).optional(),
});
export type ClosedYear = z.output<typeof closedYear>;

export function openClosedYears(db: ImportDatabase) {
  db.exec(closedYearsDdl);
  return {
    get(year: number): ClosedYear | null {
      const row = db.prepare(`SELECT body FROM ${closedYearsTable} WHERE year=?`).get(year);
      if (!row) return null;
      try {
        return closedYear.safeParse(JSON.parse(String(row.body))).data ?? null;
      } catch {
        return null;
      }
    },
    save(value: ClosedYear) {
      const body = JSON.stringify(closedYear.parse(value));
      db.prepare(`INSERT INTO ${closedYearsTable} (year, body, at) VALUES (?, ?, ?)
        ON CONFLICT(year) DO UPDATE SET body=excluded.body, at=excluded.at`).run(value.year, body, value.at);
    },
    remove(year: number) {
      if (!db.prepare(`SELECT 1 FROM ${closedYearsTable} WHERE year=?`).get(year)) return false;
      db.prepare(`DELETE FROM ${closedYearsTable} WHERE year=?`).run(year);
      return true;
    },
  };
}
export type ClosedYears = ReturnType<typeof openClosedYears>;

/**
 * K3d-2 (Н1): the closed IRPF years — one function for IRPF and «Периоды». A year is closed by its row: the owner's «год
 * закрыт» and a model 100 filed in the archive write it in their own transaction, «открыть год заново» takes it off in its
 * own; the start and a restore write the rows of years closed before (`fixClosedInputs`). A read never creates the table.
 */
export function closedYearRows(db: ImportDatabase): { year: number; reason: ClosedYear["reason"]; on: string; view: boolean }[] {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(closedYearsTable)) return [];
  return db.prepare(`SELECT year, at, json_extract(body, '$.reason') AS reason, json_type(body, '$.view') AS view FROM ${closedYearsTable} ORDER BY year`).all()
    .map(row => {
      const reason = String(row.reason);
      return { year: Number(row.year), reason: reason === "filed_100" || reason === "migration" ? reason : "closed", on: String(row.at).slice(0, 10),
        view: row.view === "object" };
    });
}

/** Backup check: every row reads as a closed year and carries its own key. */
export function verifyClosedYearRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT year, body FROM main.${closedYearsTable}`).all()) {
    requireIntegrity(closedYear.safeParse(parseJson(row.body)).data?.year === row.year);
  }
}
