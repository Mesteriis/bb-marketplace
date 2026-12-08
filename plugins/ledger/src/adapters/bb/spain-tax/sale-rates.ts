// The owner's rates of invoices in another currency (fx income, slice 3): one per invoice, the latest word kept, each
// change in the journal of «Налоги Испании». A profile from before has no table: no rate, as before.
import { saleRate, type FxRate, type SaleRate } from "../../../core/spain-tax/sale-rate.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const spainSaleRatesTable = "ledger_spain_sale_rates";
export const saleRateTables = [spainSaleRatesTable] as const;
export const saleRatesDdl = `
  CREATE TABLE IF NOT EXISTS ${spainSaleRatesTable} (
    invoice_id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;`;

const exists = (db: ImportDatabase) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(spainSaleRatesTable));

/** The rates by invoice id; a row that does not read is skipped. */
export function readSaleRates(db: ImportDatabase): Map<string, FxRate> {
  if (!exists(db)) return new Map();
  return new Map(db.prepare(`SELECT invoice_id, body FROM ${spainSaleRatesTable}`).all().flatMap(row => {
    const parsed = saleRate.safeParse(JSON.parse(String(row.body))).data;
    return parsed && parsed.invoiceId === row.invoice_id ? [[parsed.invoiceId, { rate: parsed.rate, on: parsed.on, source: parsed.source, ...parsed.direction ? { direction: parsed.direction } : {} }] as const] : [];
  }));
}

/** Writes the invoice's rate; false when it is the same as the stored one. */
export function saveSaleRate(db: ImportDatabase, value: SaleRate) {
  db.exec(saleRatesDdl);
  const body = JSON.stringify(saleRate.parse(value));
  if (db.prepare(`SELECT body FROM ${spainSaleRatesTable} WHERE invoice_id=?`).get(value.invoiceId)?.body === body) return false;
  db.prepare(`INSERT INTO ${spainSaleRatesTable} (invoice_id, body, at) VALUES (?, ?, ?)
    ON CONFLICT(invoice_id) DO UPDATE SET body=excluded.body, at=excluded.at`).run(value.invoiceId, body, new Date().toISOString());
  return true;
}

/** Backup check: every row reads as a rate of its own invoice. */
export function verifySaleRateRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT invoice_id, body FROM main.${spainSaleRatesTable}`).all()) {
    requireIntegrity(saleRate.safeParse(parseJson(row.body)).data?.invoiceId === row.invoice_id);
  }
}
