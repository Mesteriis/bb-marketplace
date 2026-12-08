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
    /** Keeps the quotes received; one already stored stays as it is. */
    keep(currency: string, quotes: readonly EcbQuote[], source: string, receivedAt: string) {
      db.exec(ecbRatesDdl);
      for (const quote of quotes) {
        const body = ecbRate.parse({ currency, day: quote.day, value: quote.value, source, receivedAt });
        db.prepare(`INSERT INTO ${ecbRatesTable} (currency, day, body) VALUES (?, ?, ?) ON CONFLICT(currency, day) DO NOTHING`)
          .run(currency, quote.day, JSON.stringify(body));
      }
    },
  };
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
export async function readEcbAnswer(fetcher: () => typeof fetch, request: EcbRequest): Promise<{ text: string } | { error: string }> {
  let response: Response;
  try {
    response = await fetcher()(request.url, { headers: { accept: "text/csv" }, redirect: "error", signal: AbortSignal.timeout(10_000) });
  } catch {
    return { error: "ЕЦБ не ответил: курс не получен, введите его вручную." };
  }
  if (response.status !== 200) return { error: `ЕЦБ ответил кодом ${response.status}: курс не получен.` };
  try {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) return { error: "Ответ ЕЦБ слишком большой: курс не получен." };
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { error: "Ответ ЕЦБ не прочитан: курс не получен." };
  }
}
