// Receipts of the earlier bank reconciliation are JSON (the reconciliation writes them, a backup checks them). A row that
// is not JSON must not break a read: SQL reads it through `receiptJson`, which gives NULL for it, so the row is skipped
// like any receipt without the field, and `warnMalformedReceipts` says so in the log.
import type { ImportDatabase } from "../import.ts";

/** The receipt column as JSON or NULL: use it in place of `<alias>.receipt` inside json_* functions. */
export const receiptJson = (alias: string) => `(CASE WHEN json_valid(${alias}.receipt) THEN ${alias}.receipt END)`;

/** Logs how many receipts of a table are not JSON (they are skipped); says nothing when all are. */
export function warnMalformedReceipts(db: ImportDatabase, table: "ledger_bank_payments" | "ledger_bank_non_invoice",
  warn: (message: string) => void = message => console.warn(message)) {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(table)) return 0;
  const count = Number(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE NOT json_valid(receipt)`).get()?.n ?? 0);
  if (count) warn(`Ledger: квитанций сверки не в формате JSON в ${table}: ${count}; они пропущены при чтении.`);
  return count;
}
