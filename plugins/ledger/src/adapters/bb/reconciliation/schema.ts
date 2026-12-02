import type { ImportDatabase } from "../import.ts";

// Keep the column order and numeric values of existing receipts. Native invoice
// numbers can also be text, including prefixes and leading zeroes.
export const paymentTable = `CREATE TABLE IF NOT EXISTS ledger_bank_payments (
      account TEXT NOT NULL, id TEXT NOT NULL,
      archive TEXT NOT NULL, year INTEGER NOT NULL, number ANY NOT NULL,
      net_minor TEXT NOT NULL, fee_minor TEXT NOT NULL, token TEXT NOT NULL, receipt TEXT NOT NULL,
      PRIMARY KEY (account, id),
      FOREIGN KEY (account, id) REFERENCES ledger_bank_operations (account, id)
    ) STRICT;`;
export const invoiceIndex = `CREATE INDEX IF NOT EXISTS ledger_bank_payments_invoice
      ON ledger_bank_payments (archive, year, number);`;

export function usesLegacyPaymentNumbers(db: ImportDatabase) {
  return db.prepare("SELECT type FROM pragma_table_info('ledger_bank_payments', 'main') WHERE name='number'").get()?.type === "INTEGER";
}

export function migratePaymentNumbers(db: ImportDatabase) {
  db.exec(`ALTER TABLE ledger_bank_payments RENAME TO ledger_bank_payments_legacy;
    ${paymentTable}
    INSERT INTO ledger_bank_payments SELECT * FROM ledger_bank_payments_legacy ORDER BY rowid;
    DROP TABLE ledger_bank_payments_legacy;
    ${invoiceIndex}`);
}
