// The owner's criterion of imputation of a year («IRPF» → «Решения года»), read where a text depends on it (small slice 6):
// by devengo the income is the invoices, so a receipt's money is not claimed to be in it.
import type { ImportDatabase } from "../import.ts";
import { irpfYearsTable } from "./schema.ts";

export function incomeCriterionOf(db: ImportDatabase, year: number): "accrual" | "cash" | null {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(irpfYearsTable)) return null;
  const row = db.prepare(`SELECT body FROM ${irpfYearsTable} WHERE year = ?`).get(year);
  if (!row) return null;
  try {
    const value = (JSON.parse(String(row.body)) as { incomeCriterion?: unknown }).incomeCriterion;
    return value === "accrual" || value === "cash" ? value : null;
  } catch {
    return null;
  }
}
