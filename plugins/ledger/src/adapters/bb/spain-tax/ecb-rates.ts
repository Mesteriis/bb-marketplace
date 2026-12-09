// The ECB's reference quotes Ledger has received (ECB rate slice): one row per currency and day — the quote as published
// (units for 1 EUR), where it came from and when. A quote once received is never asked again and never changed. Only the
// owner's «Предложить курс ЕЦБ» fills the table; reads never write here.
import { z } from "zod";
import type { EcbQuote, EcbRequest } from "../../../core/spain-tax/ecb-rate.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const ecbRatesTable = "ledger_ecb_rates";
export const ecbRateTables = [ecbRatesTable] as const;
export const ecbRatesDdl = `
  CREATE TABLE IF NOT EXISTS ${ecbRatesTable} (
    currency TEXT NOT NULL, day TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), PRIMARY KEY (currency, day)
  ) STRICT;`;

export const ecbRate = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/u), day: z.iso.date(),
  value: z.string().regex(/^(0|[1-9][0-9]{0,5})(\.[0-9]{1,8})?$/u).refine(value => Number(value) > 0),
  source: z.string().startsWith("https://data-api.ecb.europa.eu/service/data/EXR/"), receivedAt: z.iso.datetime(),
});
export type EcbRate = z.output<typeof ecbRate>;

const exists = (db: ImportDatabase) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(ecbRatesTable));

export function openEcbRates(db: ImportDatabase) {
  return {
    /** The quotes of a currency between two days; a read never creates the table. */
    quotes(currency: string, from: string, until: string): EcbQuote[] {
      if (!exists(db)) return [];
      return db.prepare(`SELECT body FROM ${ecbRatesTable} WHERE currency=? AND day BETWEEN ? AND ? ORDER BY day`).all(currency, from, until)
        .flatMap(row => {
          const parsed = ecbRate.safeParse(JSON.parse(String(row.body))).data;
          return parsed ? [{ day: parsed.day, value: parsed.value }] : [];
        });
    },
    /** The days a currency has a quote for, in order. */
    days(currency: string): string[] {
      if (!exists(db)) return [];
      return db.prepare(`SELECT day FROM ${ecbRatesTable} WHERE currency=? ORDER BY day`).all(currency).map(row => String(row.day));
    },
    /** Keeps the quotes received; one already stored stays as it is. How many were new. */
    keep(currency: string, quotes: readonly EcbQuote[], source: string, receivedAt: string) {
      db.exec(ecbRatesDdl);
      let added = 0;
      for (const quote of quotes) {
        const body = ecbRate.parse({ currency, day: quote.day, value: quote.value, source, receivedAt });
        const result = db.prepare(`INSERT INTO ${ecbRatesTable} (currency, day, body) VALUES (?, ?, ?) ON CONFLICT(currency, day) DO NOTHING`)
          .run(currency, quote.day, JSON.stringify(body)) as { changes?: number | bigint };
        added += Number(result.changes ?? 0);
      }
      return added;
    },
  };
}

/** One run of the step that keeps the history (rates history slice): what came, what is covered after it, what is left. */
export const ecbRun = z.strictObject({
  id: z.string().min(1).max(100), trigger: z.enum(["auto", "button"]),
  /** Ledger's day of the run and the last day it asked for (today, or yesterday before the day's publication). */
  day: z.iso.date(), until: z.iso.date(),
  startedAt: z.iso.datetime(), finishedAt: z.iso.datetime(), received: z.int().min(0), left: z.int().min(0), error: z.string().max(300).nullable(),
  /** The span asked with an answer, by currency, after this run: the history the next run goes on from. */
  coverage: z.record(z.string().regex(/^[A-Z]{3}$/u), z.strictObject({ from: z.iso.date(), through: z.iso.date() })),
  /** Each currency's own error of the run (review 1, finding 3): one currency's failure does not stop the others. */
  failed: z.record(z.string().regex(/^[A-Z]{3}$/u), z.string().max(300)).optional(),
  /** By currency, the last day the ECB answered through without an error, empty or not (review 2, finding 1): an automatic run
   *  asks a currency only for a later day. Carried from run to run. */
  answered: z.record(z.string().regex(/^[A-Z]{3}$/u), z.iso.date()).optional(),
  /** Currencies the ECB has no series for (404 or empty with no quote ever kept), with the day it said so (review 2,
   *  finding 2): asked once a day, not an error. Carried from run to run. */
  unpublished: z.record(z.string().regex(/^[A-Z]{3}$/u), z.iso.date()).optional(),
});
export type EcbRun = z.output<typeof ecbRun>;
export const ecbRunsTable = "ledger_ecb_runs";
export const ecbRunTables = [ecbRunsTable] as const;
export const ecbRunsDdl = `
  CREATE TABLE IF NOT EXISTS ${ecbRunsTable} (
    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;`;

/** The runs' journal: the last twenty kept; the latest one's coverage is where the history stands. */
export function openEcbRuns(db: ImportDatabase) {
  const has = () => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(ecbRunsTable));
  // Ties of the start (the same instant) go by the order of recording, the rowid — not by the random id (review of 16.2).
  const all = (): EcbRun[] => has() ? db.prepare(`SELECT body FROM ${ecbRunsTable} ORDER BY rowid`).all()
    .flatMap(row => ecbRun.safeParse(JSON.parse(String(row.body))).data ?? []).sort((a, b) => a.startedAt.localeCompare(b.startedAt)) : [];
  return {
    all,
    last: (): EcbRun | null => all().at(-1) ?? null,
    record(run: EcbRun) {
      db.exec(ecbRunsDdl);
      db.prepare(`INSERT INTO ${ecbRunsTable} (id, body) VALUES (?, ?)`).run(run.id, JSON.stringify(ecbRun.parse(run)));
      const old = all().slice(0, -20);
      for (const row of old) db.prepare(`DELETE FROM ${ecbRunsTable} WHERE id=?`).run(row.id);
    },
  };
}

/** Each currency's kept quotes: the first and last day and how many. */
export function ecbStored(db: ImportDatabase) {
  if (!exists(db)) return [];
  return db.prepare(`SELECT currency, min(day) AS first, max(day) AS last, count(*) AS days FROM ${ecbRatesTable} GROUP BY currency ORDER BY currency`).all()
    .map(row => ({ currency: String(row.currency), first: String(row.first), last: String(row.last), days: Number(row.days) }));
}

/** Backup check: every run reads as one. */
export function verifyEcbRunRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT id, body FROM main.${ecbRunsTable}`).all()) requireIntegrity(ecbRun.safeParse(parseJson(row.body)).data?.id === row.id);
}

/** Backup check: every row reads as a quote of its own currency and day. */
export function verifyEcbRateRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT currency, day, body FROM main.${ecbRatesTable}`).all()) {
    const parsed = ecbRate.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed?.currency === row.currency && parsed?.day === row.day);
  }
}

const maxBytes = 256 * 1024;

/** The ECB's answer to one request as text, or the reason there is none: only the currency and the days go out. */
export async function readEcbAnswer(fetcher: () => typeof fetch, request: Pick<EcbRequest, "url">): Promise<{ text: string } | { error: string; transient?: true; status?: number }> {
  let response: Response;
  try {
    response = await fetcher()(request.url, { headers: { accept: "text/csv" }, redirect: "error", signal: AbortSignal.timeout(10_000) });
  } catch {
    // No answer or the time out: worth asking again (the service loses requests now and then).
    return { error: "ЕЦБ не ответил: курс не получен, введите его вручную.", transient: true };
  }
  if (response.status !== 200) {
    return { error: `ЕЦБ ответил кодом ${response.status}: курс не получен.`, status: response.status,
      ...response.status >= 500 || response.status === 429 ? { transient: true as const } : {} };
  }
  try {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) return { error: "Ответ ЕЦБ слишком большой: курс не получен." };
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { error: "Ответ ЕЦБ не прочитан: курс не получен." };
  }
}
