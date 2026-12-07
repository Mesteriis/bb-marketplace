// «Сколько должен клиент» — one read of the settlements register for every consumer: the forecast, the activity
// counters, the overview, «Кешфлоу» and the clients' registry. Read only; no register yet is no debt.
import type { ImportDatabase } from "../import.ts";
import { annulledInvoices } from "../invoices/annulled.ts";
import { domesticClients, readInvoiceCatalog, type InvoiceCatalog } from "../invoices/catalog.ts";
import { settlementMovesTable } from "./schema.ts";
import { incomeShares } from "../../../core/settlements/income.ts";
import type { ClientExcess } from "../../../core/settlements/excess.ts";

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

/**
 * Invoices with a rest, by the register; the date is the document's (its issue, or the period's last day for a
 * carried-over one without a date) — a correction's storno and repost never move it.
 */
export function openInvoiceRests(db: ImportDatabase, filter: { clientId?: string; contractId?: string } = {},
  catalog?: InvoiceCatalog): OpenInvoiceRest[] {
  if (!registerExists(db)) return [];
  let dates: Map<string, string> | null = catalog ? new Map(catalog.invoices.map(row => [row.id, row.issuedOn])) : null;
  const dateOf = (id: string, fallback: string) => {
    dates ??= new Map(readInvoiceCatalog(db).invoices.map(row => [row.id, row.issuedOn]));
    return dates.get(id) ?? fallback;
  };
  return db.prepare(`SELECT invoice_id, client_id, contract_id, currency,
      max(CASE WHEN kind='invoice' THEN date END) AS date, sum(CASE WHEN kind='invoice' THEN CAST(minor AS INTEGER) ELSE 0 END) AS total,
      sum(CAST(minor AS INTEGER)) AS rest
    FROM ${settlementMovesTable} WHERE invoice_id IS NOT NULL AND (? IS NULL OR client_id=?) AND (? IS NULL OR contract_id=?)
    GROUP BY invoice_id, client_id, contract_id, currency HAVING rest > 0 ORDER BY invoice_id`)
    .all(filter.clientId ?? null, filter.clientId ?? null, filter.contractId ?? null, filter.contractId ?? null)
    .flatMap(row => row.date === null ? [] : [{ invoiceId: String(row.invoice_id), clientId: String(row.client_id), contractId: String(row.contract_id),
      currency: String(row.currency), date: dateOf(String(row.invoice_id), String(row.date)), totalMinor: BigInt(String(row.total)).toString(), restMinor: BigInt(String(row.rest)).toString() }])
    .sort((a, b) => a.date.localeCompare(b.date) || a.invoiceId.localeCompare(b.invoiceId));
}

/** A contract's issued invoices by payment: paid, partly paid, not paid (voided ones are none of these). */
export function invoiceCounts(db: ImportDatabase, scope: { clientId: string; contractId: string }) {
  if (!registerExists(db)) return { paid: 0, partial: 0, unpaid: 0 };
  const counts = { paid: 0, partial: 0, unpaid: 0 };
  // A Ledger invoice voided or rectified to zero stands as voided (one definition: invoices/annulled.ts).
  const annulled = annulledInvoices(db);
  for (const row of db.prepare(`SELECT invoice_id, sum(CASE WHEN kind='invoice' THEN CAST(minor AS INTEGER) ELSE 0 END) AS total,
      sum(CASE WHEN kind='void' THEN 1 ELSE 0 END) AS voided, sum(CAST(minor AS INTEGER)) AS rest
    FROM ${settlementMovesTable} WHERE client_id=? AND contract_id=? AND invoice_id IS NOT NULL GROUP BY invoice_id`).all(scope.clientId, scope.contractId)) {
    // A voided invoice, or one a correction took off this contract (its invoice moves net to zero), is none of these.
    if (Number(row.voided) || BigInt(String(row.total)) <= 0n) continue;
    if (String(row.invoice_id).startsWith("manual:") && annulled.has(String(row.invoice_id).slice("manual:".length))) continue;
    const rest = BigInt(String(row.rest));
    if (rest <= 0n) counts.paid++;
    else if (rest < BigInt(String(row.total))) counts.partial++;
    else counts.unpaid++;
  }
  return counts;
}

/** Open invoices with their number and period for labels (reads the invoice documents). */
export function labelledOpenInvoices(db: ImportDatabase) {
  const catalog = readInvoiceCatalog(db);
  const open = openInvoiceRests(db, {}, catalog);
  if (!open.length) return [];
  const invoices = new Map(catalog.invoices.map(row => [row.id, row]));
  // The number as the owner reads it: the series number (`ACME/2026/7`) when the contract has a code (K1b).
  return open.map(row => ({ ...row, number: (() => {
    const invoice = invoices.get(row.invoiceId);
    return invoice ? invoice.reference ?? invoice.number : null;
  })(), period: invoices.get(row.invoiceId)?.period ?? null }));
}

/** «Кешфлоу»: each client's rest by currency with the client's name. */
export function receivablesOf(db: ImportDatabase) {
  const balances = clientBalances(db);
  if (!balances.length) return [];
  const names = new Map(db.prepare("SELECT id, json_extract(body, '$.name') AS name FROM ledger_registry_records WHERE kind='client'").all()
    .map(row => [String(row.id), String(row.name ?? row.id)]));
  return balances.map(row => ({ clientId: row.clientId, client: names.get(row.clientId) ?? row.clientId, currency: row.currency, minor: row.minor }));
}

/**
 * Invoices as their rectifying invoices left them (K1 audit): the sum to pay and its base. One without a base of its own (a
 * month's calculation, a carried-over one) is all base (small slice 5: its fee is an expense too).
 */
function correctedInvoices(db: ImportDatabase) {
  return readInvoiceCatalog(db).invoices.filter(row => row.state !== "draft")
    .map(row => {
      const corrections = row.rectifications ?? [];
      const total = BigInt(row.totalMinor) + corrections.reduce((sum, item) => sum + BigInt(item.amountMinor), 0n);
      const base = row.baseMinor === undefined ? total
        : BigInt(row.baseMinor) + corrections.flatMap(item => item.lines ?? []).reduce((sum, line) => sum + BigInt(line.minor), 0n);
      return { invoiceId: row.id, totalMinor: total.toString(), baseMinor: base.toString() };
    });
}

/** The bank operation (`account\u0000operation`) of a move's document: a payment document, or an earlier `["bank", …]` link. */
function paymentOperations(db: ImportDatabase) {
  const operations = new Map(db.prepare("SELECT id, account, operation_id FROM ledger_settlement_payments").all()
    .map(row => [String(row.id), `${String(row.account)}\u0000${String(row.operation_id)}`]));
  return (document: string) => {
    const legacy = document.startsWith("[") ? JSON.parse(document) as string[] : null;
    return legacy?.[0] === "bank" ? `${legacy[1]}\u0000${legacy[2]}` : operations.get(document);
  };
}

/**
 * What each contract's client paid beyond its invoices by `through` (inclusive; absent — today, every move): the register's
 * moves dated by then — invoices, payments, corrections, voids, set-offs (a set-off nets to nothing) — summed by contract
 * and currency. Spanish clients only: their IVA is the question. A later event never changes an earlier date's sum: a
 * correction is dated its day, a payment moved to another invoice keeps its own date (small slice 4).
 */
export function clientExcess(db: ImportDatabase, through?: string): ClientExcess[] {
  if (!registerExists(db)) return [];
  const domestic = domesticClients(db);
  return db.prepare(`SELECT client_id, contract_id, currency, -sum(CAST(minor AS INTEGER)) AS excess FROM ${settlementMovesTable}
    WHERE (? IS NULL OR date <= ?) GROUP BY client_id, contract_id, currency HAVING excess > 0 ORDER BY contract_id, currency, client_id`)
    .all(through ?? null, through ?? null)
    .filter(row => domestic(String(row.client_id)))
    .map(row => ({ contractId: String(row.contract_id), currency: String(row.currency), minor: String(row.excess) }));
}

/**
 * The bank fee each receipt left with the bank (the fee of its payment document, marked by the owner), by bank operation:
 * an expense of the activity, whole (small slice 5; art. 20.Uno.18º LIVA exempts the transfer — no IVA in it).
 */
export function receiptFees(db: ImportDatabase) {
  const result = new Map<string, string>();
  if (!registerExists(db)) return result;
  const operationOf = paymentOperations(db);
  const moves = db.prepare(`SELECT id, document, minor, reverses FROM ${settlementMovesTable} WHERE kind = 'fee'`).all();
  const reversed = new Set(moves.flatMap(row => row.reverses === null ? [] : [String(row.reverses)]));
  for (const row of moves) {
    if (row.reverses !== null || reversed.has(String(row.id))) continue;
    const operation = operationOf(String(row.document));
    if (operation) result.set(operation, (BigInt(result.get(operation) ?? "0") - BigInt(String(row.minor))).toString());
  }
  for (const [key, minor] of result) if (BigInt(minor) <= 0n) result.delete(key);
  return result;
}

/**
 * The activity's income of each receipt that pays an invoice (K1, small slice 5): the base share of what it paid — the IVA
 * share out, a bank fee and a retention in. Only receipts whose income is not the receipt itself; empty while none.
 */
export function ivaIncome(db: ImportDatabase, receipts: readonly { account: string; id: string; minor: string }[]) {
  const result = new Map<string, string>();
  if (!registerExists(db)) return result;
  // The IVA share of what a receipt pays is that of the invoice as its rectifying invoices left it (K1 audit): a line
  // with IVA taken off leaves the rest without IVA.
  const invoices = correctedInvoices(db);
  if (!invoices.length) return result;
  const wanted = new Set(invoices.map(row => row.invoiceId));
  const operationOf = paymentOperations(db);
  const moves = db.prepare(`SELECT id, kind, invoice_id, document, minor, reverses FROM ${settlementMovesTable}
    WHERE kind IN ('payment', 'fee') ORDER BY date, rowid`).all();
  const reversed = new Set(moves.flatMap(row => row.reverses === null ? [] : [String(row.reverses)]));
  const byDocument = new Map<string, { operation: string; invoiceId: string; netMinor: bigint; feeMinor: bigint }>();
  for (const row of moves) {
    if (row.reverses !== null || reversed.has(String(row.id)) || !wanted.has(String(row.invoice_id))) continue;
    const document = String(row.document);
    const operation = operationOf(document);
    if (!operation) continue;
    const key = JSON.stringify([document, row.invoice_id]);
    const entry = byDocument.get(key) ?? { operation, invoiceId: String(row.invoice_id), netMinor: 0n, feeMinor: 0n };
    if (row.kind === "payment") entry.netMinor -= BigInt(String(row.minor));
    else entry.feeMinor -= BigInt(String(row.minor));
    byDocument.set(key, entry);
  }
  const shares = incomeShares(invoices, [...byDocument.values()].map(row => ({ ...row, netMinor: row.netMinor.toString(),
    feeMinor: row.feeMinor.toString() })));
  for (const receipt of receipts) {
    const share = shares.get(`${receipt.account}\u0000${receipt.id}`);
    if (share !== undefined) result.set(`${receipt.account}\u0000${receipt.id}`, (BigInt(receipt.minor) + share).toString());
  }
  return result;
}
