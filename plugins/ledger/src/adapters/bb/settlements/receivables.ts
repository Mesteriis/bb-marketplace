// «Сколько должен клиент» — one read of the settlements register for every consumer: the forecast, the activity
// counters, the overview, «Кешфлоу» and the clients' registry. Read only; no register yet is no debt.
import type { ImportDatabase } from "../import.ts";
import { readInvoiceCatalog } from "../invoices/catalog.ts";
import { settlementMovesTable } from "./schema.ts";

const registerExists = (db: ImportDatabase) =>
  Boolean(db.prepare(`SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='${settlementMovesTable}'`).get());

export type ClientBalance = { clientId: string; currency: string; minor: string; advanceMinor: string };

/** What each client owes by currency (contracts together); currencies are never added up. */
export function clientBalances(db: ImportDatabase, filter: { clientId?: string; contractId?: string } = {}): ClientBalance[] {
  if (!registerExists(db)) return [];
  return db.prepare(`SELECT client_id, currency, sum(CAST(minor AS INTEGER)) AS rest,
      -sum(CASE WHEN invoice_id IS NULL THEN CAST(minor AS INTEGER) ELSE 0 END) AS advance
    FROM ${settlementMovesTable} WHERE (? IS NULL OR client_id=?) AND (? IS NULL OR contract_id=?)
    GROUP BY client_id, currency ORDER BY client_id, currency`)
    .all(filter.clientId ?? null, filter.clientId ?? null, filter.contractId ?? null, filter.contractId ?? null)
    .map(row => ({ clientId: String(row.client_id), currency: String(row.currency), minor: BigInt(String(row.rest)).toString(),
      advanceMinor: (BigInt(String(row.advance)) > 0n ? BigInt(String(row.advance)) : 0n).toString() }));
}

export type OpenInvoiceRest = {
  invoiceId: string; clientId: string; contractId: string; currency: string; date: string; totalMinor: string; restMinor: string;
};

/** Invoices with a rest, by the register: the invoice's own move gives its date and amount. */
export function openInvoiceRests(db: ImportDatabase, filter: { clientId?: string; contractId?: string } = {}): OpenInvoiceRest[] {
  if (!registerExists(db)) return [];
  return db.prepare(`SELECT invoice_id, client_id, contract_id, currency,
      max(CASE WHEN kind='invoice' THEN date END) AS date, sum(CASE WHEN kind='invoice' THEN CAST(minor AS INTEGER) ELSE 0 END) AS total,
      sum(CAST(minor AS INTEGER)) AS rest
    FROM ${settlementMovesTable} WHERE invoice_id IS NOT NULL AND (? IS NULL OR client_id=?) AND (? IS NULL OR contract_id=?)
    GROUP BY invoice_id, client_id, contract_id, currency HAVING rest > 0 ORDER BY date, invoice_id`)
    .all(filter.clientId ?? null, filter.clientId ?? null, filter.contractId ?? null, filter.contractId ?? null)
    .flatMap(row => row.date === null ? [] : [{ invoiceId: String(row.invoice_id), clientId: String(row.client_id), contractId: String(row.contract_id),
      currency: String(row.currency), date: String(row.date), totalMinor: BigInt(String(row.total)).toString(), restMinor: BigInt(String(row.rest)).toString() }]);
}

/** A contract's issued invoices by payment: paid, partly paid, not paid (voided ones are none of these). */
export function invoiceCounts(db: ImportDatabase, scope: { clientId: string; contractId: string }) {
  if (!registerExists(db)) return { paid: 0, partial: 0, unpaid: 0 };
  const counts = { paid: 0, partial: 0, unpaid: 0 };
  for (const row of db.prepare(`SELECT sum(CASE WHEN kind='invoice' THEN CAST(minor AS INTEGER) ELSE 0 END) AS total,
      sum(CASE WHEN kind='void' THEN 1 ELSE 0 END) AS voided, sum(CAST(minor AS INTEGER)) AS rest
    FROM ${settlementMovesTable} WHERE client_id=? AND contract_id=? AND invoice_id IS NOT NULL GROUP BY invoice_id`).all(scope.clientId, scope.contractId)) {
    // A voided invoice, or one a correction took off this contract (its invoice moves net to zero), is none of these.
    if (Number(row.voided) || BigInt(String(row.total)) <= 0n) continue;
    const rest = BigInt(String(row.rest));
    if (rest <= 0n) counts.paid++;
    else if (rest < BigInt(String(row.total))) counts.partial++;
    else counts.unpaid++;
  }
  return counts;
}

/** Open invoices with their number and period for labels (reads the invoice documents). */
export function labelledOpenInvoices(db: ImportDatabase) {
  const open = openInvoiceRests(db);
  if (!open.length) return [];
  const invoices = new Map(readInvoiceCatalog(db).invoices.map(row => [row.id, row]));
  return open.map(row => ({ ...row, number: invoices.get(row.invoiceId)?.number ?? null, period: invoices.get(row.invoiceId)?.period ?? null }));
}

/** «Кешфлоу»: each client's rest by currency with the client's name. */
export function receivablesOf(db: ImportDatabase) {
  const balances = clientBalances(db);
  if (!balances.length) return [];
  const names = new Map(db.prepare("SELECT id, json_extract(body, '$.name') AS name FROM ledger_registry_records WHERE kind='client'").all()
    .map(row => [String(row.id), String(row.name ?? row.id)]));
  return balances.map(row => ({ clientId: row.clientId, client: names.get(row.clientId) ?? row.clientId, currency: row.currency, minor: row.minor }));
}
