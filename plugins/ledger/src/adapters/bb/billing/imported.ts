import { BillingError } from "../../../core/billing/contracts.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";

export function importedInvoices(db: ImportDatabase, archive: string) {
  function exists() {
    return db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='imported_invoices'").get();
  }

  return {
    list() {
      if (!exists()) return [];
      return db.prepare(`
        SELECT archive, year, number, period, currency, minor, pdf_hash AS sha256
        FROM main.imported_invoices WHERE archive=?
        ORDER BY year DESC, number DESC
      `).all(archive);
    },
    read(year: number, number: number) {
      const row = exists() && db.prepare(`
        SELECT period, currency, minor, record, record_hash, pdf, pdf_hash
        FROM main.imported_invoices WHERE archive=? AND year=? AND number=?
      `).get(archive, year, number);
      if (!row) throw new BillingError("not_found", "Архивный оригинал счёта не найден.");
      if (!(row.pdf instanceof Uint8Array) || sha256(row.pdf) !== row.pdf_hash
        || !(row.record instanceof Uint8Array) || sha256(row.record) !== row.record_hash) {
        throw new BillingError("conflict", "Контрольная сумма архивного счёта не совпала.");
      }
      return { period: row.period, currency: row.currency, minor: row.minor, bytes: Buffer.from(row.pdf) };
    },
  };
}
