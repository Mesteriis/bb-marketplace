// The Bank of Russia's official euro rates Ledger has received (small slice 10): one row per requested day — the rate in
// force that day, its nominal, the day the bank set it, where it came from and when it was received. A rate once
// received is never asked again and never changed. The runs of the step that fills the table are kept beside it (the last
// twenty): how many days came, how many are left, the last error in Ledger's own words. Reads never write here.
import { z } from "zod";
import type { RateQuote } from "../../../core/russia-tax/foreign.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";
import { cbrHistoryRate } from "./cbr-history.ts";

export const cbrEurRatesTable = "ledger_cbr_eur_rates";
export const cbrEurRunsTable = "ledger_cbr_eur_runs";
export const cbrEurTables = [cbrEurRatesTable, cbrEurRunsTable] as const;
export const cbrEurTablesDdl = `
  CREATE TABLE IF NOT EXISTS ${cbrEurRatesTable} (
    day TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${cbrEurRunsTable} (
    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;`;

const day = z.iso.date();
export const cbrEurRate = z.strictObject({
  /** The day asked for (a payslip's payment day or a month's last day). */
  day,
  /** The day the bank set the rate in force on `day` (DD.MM.YYYY, as the bank says it). */
  date: z.string().regex(/^\d{2}\.\d{2}\.\d{4}$/u),
  value: z.string().regex(/^[1-9]\d{0,5}\.\d{1,4}$/u), nominal: z.int().min(1).max(1_000_000),
  source: z.string().startsWith("https://www.cbr.ru/scripts/XML_daily.asp?date_req="), receivedAt: z.iso.datetime(),
});
export type CbrEurRate = z.output<typeof cbrEurRate>;
export const cbrEurRun = z.strictObject({
  id: z.string().min(1).max(100), startedAt: z.iso.datetime(), finishedAt: z.iso.datetime(),
  received: z.int().min(0), left: z.int().min(0), error: z.string().max(300).nullable(),
});
export type CbrEurRun = z.output<typeof cbrEurRun>;

const exists = (db: ImportDatabase, table: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(table));

export function openCbrEurStore(db: ImportDatabase) {
  return {
    /**
     * The rate of a day as model 100 reads it: the day's own row when small slice 10 stored one (unchanged), otherwise the
     * rate in force from the history (rates history slice); `null` — neither. A read never creates a table.
     */
    rate(date: string): RateQuote | null {
      const row = exists(db, cbrEurRatesTable) ? db.prepare(`SELECT body FROM ${cbrEurRatesTable} WHERE day=?`).get(date) : undefined;
      const parsed = row ? cbrEurRate.safeParse(JSON.parse(String(row.body))).data : undefined;
      return parsed ? { date: parsed.date, value: parsed.value, nominal: parsed.nominal, source: parsed.source } : cbrHistoryRate(db, date);
    },
    /** Days of the list without a stored rate. */
    missing(days: readonly string[]) {
      return [...new Set(days)].sort().filter(date => this.rate(date) === null);
    },
    /** Keeps a received rate; one already stored stays as it is. */
    keep(value: CbrEurRate) {
      db.exec(cbrEurTablesDdl);
      db.prepare(`INSERT INTO ${cbrEurRatesTable} (day, body) VALUES (?, ?) ON CONFLICT(day) DO NOTHING`).run(value.day, JSON.stringify(cbrEurRate.parse(value)));
    },
    /** Records a run; the last twenty are kept. */
    record(run: CbrEurRun) {
      db.exec(cbrEurTablesDdl);
      db.prepare(`INSERT INTO ${cbrEurRunsTable} (id, body) VALUES (?, ?)`).run(run.id, JSON.stringify(cbrEurRun.parse(run)));
      db.prepare(`DELETE FROM ${cbrEurRunsTable} WHERE id NOT IN (SELECT id FROM ${cbrEurRunsTable}
        ORDER BY json_extract(body, '$.startedAt') DESC, id DESC LIMIT 20)`).run();
    },
    /** The latest run and how many rates are stored. */
    status(): { stored: number; last: CbrEurRun | null } {
      if (!exists(db, cbrEurRatesTable)) return { stored: 0, last: null };
      const stored = Number(db.prepare(`SELECT count(*) AS n FROM ${cbrEurRatesTable}`).get()!.n);
      const row = db.prepare(`SELECT body FROM ${cbrEurRunsTable} ORDER BY json_extract(body, '$.startedAt') DESC, id DESC LIMIT 1`).get();
      return { stored, last: row ? cbrEurRun.parse(JSON.parse(String(row.body))) : null };
    },
  };
}
export type CbrEurStore = ReturnType<typeof openCbrEurStore>;

/** Backup check: every row reads as a rate of its own day, every run as a run of its own id. */
export function verifyCbrEurRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT day, body FROM main.${cbrEurRatesTable}`).all()) {
    requireIntegrity(cbrEurRate.safeParse(parseJson(row.body)).data?.day === row.day);
  }
  for (const row of db.prepare(`SELECT id, body FROM main.${cbrEurRunsTable}`).all()) {
    requireIntegrity(cbrEurRun.safeParse(parseJson(row.body)).data?.id === row.id);
  }
}
