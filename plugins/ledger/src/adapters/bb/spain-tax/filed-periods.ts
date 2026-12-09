// What a filed quarter was filed with: the deduction rows of model 130, the quarter of model 303 and the form 349, written
// when the declaration enters the AEAT archive (a provisional list for 303 and 349), when the owner records the filing, or
// when the result is entered. Reads of a filed quarter give these figures; what
// changed later is listed beside them, never applied.
import { z } from "zod";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";
import { pendingDeclaration } from "../tax-archive/pending.ts";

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
  /**
   * Written when the declaration entered the AEAT archive and the owner had not recorded the filing (review 4 of the K1
   * audit): the quarter's documents at that moment, `filedOn` — the archive document's day. It protects the quarter as
   * a recorded list does; the owner's record replaces it once (`confirm`), and nothing else ever changes it.
   */
  provisional: z.literal(true).optional(),
  /**
   * 130 (K3b, discrepancy 9): the quarter's income as the target counted it when the filing was fixed — the books' lines
   * `income:`/`advance:` by cash, `sale:` by devengo — with the sum and the document; `migration` — fixed at the update for a
   * filing made before (as Ledger counted it that day). Written once.
   */
  income: z.array(z.strictObject({ id: z.string().min(1).max(500), date: z.iso.date(), minor: z.string().regex(/^-?\d{1,30}$/u),
    description: z.string().max(500) })).max(20_000).optional(),
  incomeReason: z.enum(["declaration", "migration"]).optional(),
  incomeAt: z.iso.datetime().optional(),
});
export type FiledPeriod = z.output<typeof filedPeriod>;
const keyOf = (model: string, year: number, quarter: number) => `${model}:${year}:${quarter}`;

/**
 * An autoliquidación rectificativa of 303 (or a complementaria of 349) the owner recorded filed for a period (review 6 of
 * the K1 audit): the documents its list lacked join the period's composition by this record — the filing's own list is never
 * rewritten. `resultMinor` — the result on the rectificativa (303), `null` — not entered; `quotaMinor` — Ledger's quota of
 * its documents. Kept in the same table under `amend:<model>:<year>:<quarter>:<n>`.
 */
export const filedAmendment = z.strictObject({
  model: z.enum(["303", "349"]), year: z.int().min(2000).max(2100), quarter: z.int().min(1).max(4), n: z.int().min(1).max(99),
  at: z.iso.datetime(), filedOn: z.iso.date(), resultMinor: z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/u).nullable(),
  quotaMinor: z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/u), documents: z.array(z.string().min(1).max(500)).min(1).max(20_000), token: z.hash("sha256"),
  /** The day or the result corrected by the owner's explicit action (review 7): when; the values before are journalled. */
  corrected: z.iso.datetime().optional(),
});
export type FiledAmendment = z.output<typeof filedAmendment>;
const amendmentKey = (value: Pick<FiledAmendment, "model" | "year" | "quarter" | "n">) => `amend:${value.model}:${value.year}:${value.quarter}:${value.n}`;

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
    /**
     * The one allowed change of a written period: a provisional list replaced by the filing the owner records. Returns
     * the provisional record replaced; `null` when the period has none (absent, or recorded already).
     */
    confirm(value: FiledPeriod): FiledPeriod | null {
      const was = this.get(value.model, value.year, value.quarter);
      if (!was?.provisional || value.provisional) return null;
      db.prepare(`UPDATE ${filedPeriodsTable} SET body=?, at=? WHERE id=?`).run(JSON.stringify(filedPeriod.parse(value)), value.at, keyOf(value.model, value.year, value.quarter));
      return was;
    },
    /** Every recorded rectificativa (complementaria), in order. */
    amendments(): FiledAmendment[] {
      return db.prepare(`SELECT body FROM ${filedPeriodsTable} WHERE id LIKE 'amend:%' ORDER BY at, id`).all().flatMap(row => {
        try {
          const parsed = filedAmendment.safeParse(JSON.parse(String(row.body))).data;
          return parsed ? [parsed] : [];
        } catch {
          return [];
        }
      });
    },
    /** A new rectificativa of the period: numbered after the ones before it, never replacing one. */
    addAmendment(value: Omit<FiledAmendment, "n">): FiledAmendment {
      const n = this.amendments().filter(row => row.model === value.model && row.year === value.year && row.quarter === value.quarter).length + 1;
      const row = filedAmendment.parse({ ...value, n });
      db.prepare(`INSERT INTO ${filedPeriodsTable} (id, body, at) VALUES (?, ?, ?)`).run(amendmentKey(row), JSON.stringify(row), row.at);
      return row;
    },
    /** The owner's correction of a recorded rectificativa's day and result (review 7): the same record, its key unchanged. */
    fixAmendment(value: Pick<FiledAmendment, "model" | "year" | "quarter" | "n" | "filedOn" | "resultMinor">, at: string) {
      const was = this.amendments().find(row => amendmentKey(row) === amendmentKey(value));
      if (!was) return null;
      const row = filedAmendment.parse({ ...was, filedOn: value.filedOn, resultMinor: value.resultMinor, corrected: at });
      db.prepare(`UPDATE ${filedPeriodsTable} SET body=? WHERE id=?`).run(JSON.stringify(row), amendmentKey(row));
      return { before: was, after: row };
    },
    /** K3b: a filed 130 without its income snapshot (one filed before) gets it once; `false` — it has one, nothing written. */
    fixIncome(year: number, quarter: number, income: NonNullable<FiledPeriod["income"]>, reason: "declaration" | "migration", at: string) {
      const was = this.get("130", year, quarter);
      if (!was || was.income) return false;
      db.prepare(`UPDATE ${filedPeriodsTable} SET body=? WHERE id=?`).run(JSON.stringify(filedPeriod.parse({ ...was, income, incomeReason: reason, incomeAt: at })),
        keyOf("130", year, quarter));
      return true;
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
    if (String(row.id).startsWith("amend:")) {
      const amendment = filedAmendment.safeParse(parseJson(row.body)).data;
      requireIntegrity(amendment && amendmentKey(amendment) === row.id);
      continue;
    }
    const parsed = filedPeriod.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed && keyOf(parsed.model, parsed.year, parsed.quarter) === row.id);
  }
}

/**
 * K3d-3 (Н2): the quarters a 130 is filed for — one function for IRPF and «Периоды»: the filed 130's rows, which the
 * declaration's own transaction writes (K3d-6a); the declaration about to enter the archive counts too while it is counted
 * and while its transaction freezes the write-offs. A read never creates the table.
 */
export function filed130Quarters(db: ImportDatabase): { year: number; quarter: number; at: string }[] {
  const rows = db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(filedPeriodsTable)
    ? db.prepare(`SELECT json_extract(body, '$.year') AS year, json_extract(body, '$.quarter') AS quarter, at FROM ${filedPeriodsTable} WHERE id LIKE '130:%' ORDER BY id`)
      .all().map(row => ({ year: Number(row.year), quarter: Number(row.quarter), at: String(row.at) }))
    : [];
  const coming = pendingDeclaration();
  return coming?.model === "130" && coming.quarter !== null && !rows.some(row => row.year === coming.year && row.quarter === coming.quarter)
    ? [...rows, { year: coming.year, quarter: coming.quarter, at: new Date().toISOString() }] : rows;
}
