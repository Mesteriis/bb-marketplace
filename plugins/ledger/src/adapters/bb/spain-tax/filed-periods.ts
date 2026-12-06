// What a filed quarter was filed with: the deduction rows of model 130 and the quarter of model 303, written when the
// declaration enters the AEAT archive (or its result is entered). Reads of a filed quarter give these figures; what
// changed later is listed beside them, never applied.
import { z } from "zod";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const filedPeriodsTable = "ledger_filed_periods";
export const filedPeriodsTables = [filedPeriodsTable] as const;
export const filedPeriodsDdl = `
  CREATE TABLE IF NOT EXISTS ${filedPeriodsTable} (
    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;`;

export const filedPeriod = z.strictObject({
  model: z.enum(["130", "303", "349"]), year: z.int().min(2000).max(2100), quarter: z.int().min(1).max(4),
  at: z.iso.datetime(), reason: z.enum(["declaration", "result", "migration"]),
  /** 130: the deduction rows of the quarter; 303: the quarter's view; 349: its form 349. */
  value: z.unknown(),
  /**
   * A filing the owner recorded (review 3 of the K1 audit): the day on the form (`null` — the owner did not know it and
   * chose every document after the quarter by hand) and the documents the declaration holds (`<kind>:<id>`). Written
   * once; a record before it (`declaration`, `result`, `migration`) lists what its fixed view holds.
   */
  filedOn: z.iso.date().nullable().optional(),
  documents: z.array(z.string().min(1).max(500)).max(20_000).optional(),
});
export type FiledPeriod = z.output<typeof filedPeriod>;
const keyOf = (model: string, year: number, quarter: number) => `${model}:${year}:${quarter}`;

export function openFiledPeriods(db: ImportDatabase) {
  db.exec(filedPeriodsDdl);
  return {
    get(model: "130" | "303" | "349", year: number, quarter: number): FiledPeriod | null {
      const row = db.prepare(`SELECT body FROM ${filedPeriodsTable} WHERE id=?`).get(keyOf(model, year, quarter));
      if (!row) return null;
      try {
        return filedPeriod.safeParse(JSON.parse(String(row.body))).data ?? null;
      } catch {
        return null;
      }
    },
    all(model: "130" | "303" | "349"): FiledPeriod[] {
      return db.prepare(`SELECT body FROM ${filedPeriodsTable} WHERE id LIKE ? ORDER BY id`).all(`${model}:%`).flatMap(row => {
        try {
          const parsed = filedPeriod.safeParse(JSON.parse(String(row.body))).data;
          return parsed ? [parsed] : [];
        } catch {
          return [];
        }
      });
    },
    /** Written once: a period filed keeps its first record. */
    add(value: FiledPeriod) {
      const id = keyOf(value.model, value.year, value.quarter);
      if (db.prepare(`SELECT 1 FROM ${filedPeriodsTable} WHERE id=?`).get(id)) return false;
      db.prepare(`INSERT INTO ${filedPeriodsTable} (id, body, at) VALUES (?, ?, ?)`).run(id, JSON.stringify(filedPeriod.parse(value)), value.at);
      return true;
    },
  };
}
export type FiledPeriods = ReturnType<typeof openFiledPeriods>;

/** Backup check: every row reads as a filed period under its own key. */
export function verifyFiledPeriodRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, body FROM main.${filedPeriodsTable}`).all()) {
    const parsed = filedPeriod.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed && keyOf(parsed.model, parsed.year, parsed.quarter) === row.id);
  }
}
