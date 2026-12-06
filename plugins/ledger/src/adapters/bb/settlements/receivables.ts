// «Сколько должен клиент» — one read of the settlements register for every consumer: the forecast, the activity
// counters, the overview, «Кешфлоу» and the clients' registry. Read only; no register yet is no debt.
import type { ImportDatabase } from "../import.ts";
import { annulledInvoices } from "../invoices/annulled.ts";
import { readInvoiceCatalog, type InvoiceCatalog } from "../invoices/catalog.ts";
import { settlementMovesTable } from "./schema.ts";
import { incomeShares } from "../../../core/settlements/income.ts";
import type { OverpaidReceipt } from "../../../core/settlements/overpaid.ts";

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

/** Invoices with IVA in their total as their rectifying invoices left them (K1 audit). */
function correctedIvaInvoices(db: ImportDatabase) {
  return readInvoiceCatalog(db).invoices.filter(row => row.baseMinor !== undefined && row.state !== "draft")
    .map(row => {
      const corrections = row.rectifications ?? [];
      const total = BigInt(row.totalMinor) + corrections.reduce((sum, item) => sum + BigInt(item.amountMinor), 0n);
      const base = BigInt(row.baseMinor!) + corrections.flatMap(item => item.lines ?? []).reduce((sum, line) => sum + BigInt(line.minor), 0n);
      return { invoiceId: row.id, totalMinor: total.toString(), baseMinor: base.toString(), corrected: corrections.length > 0 };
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
 * Receipts that paid an invoice with IVA and came in beyond it once a correction lowered the invoice (small slice 3): the
 * register's advance of the same document beyond the advance the payment declared. Income 130 counts the whole receipt and 303 charges no IVA on that part — said, never recalculated.
 * `operation` — the bank operation of the receipt, absent for a document without one.
 */
export function overpaidReceipts(db: ImportDatabase): (OverpaidReceipt & { operation?: string })[] {
  if (!registerExists(db)) return [];
  // Invoices with IVA a rectifying invoice lowered: only such a correction frees a payment (small slice 4, finding 5 — the
  // invoices named are the corrected ones of the payment, not all it paid).
  const corrected = new Set(correctedIvaInvoices(db).filter(row => row.corrected && BigInt(row.baseMinor) < BigInt(row.totalMinor)
    && BigInt(row.totalMinor) > 0n).map(row => row.invoiceId));
  if (!corrected.size) return [];
  const moves = db.prepare(`SELECT id, kind, invoice_id, contract_id, currency, date, document, minor, reverses FROM ${settlementMovesTable}
    WHERE invoice_id IS NULL ORDER BY date, rowid`).all();
  const reversed = new Set(moves.flatMap(row => row.reverses === null ? [] : [String(row.reverses)]));
  const live = moves.filter(row => row.reverses === null && !reversed.has(String(row.id)));
  // What the payment declared: its invoices and the advance beyond them. The invoices are those of its distribution, not
  // of its live moves — a correction may free the payment whole (review of small slice 3, finding 1). An earlier
  // `["bank", …]` link declares nothing: its advance stays an advance.
  const payments = new Map(db.prepare("SELECT id, body FROM ledger_settlement_payments").all().map(row => {
    const body = JSON.parse(String(row.body)) as { advanceMinor?: string; allocations?: { invoiceId: string }[] };
    return [String(row.id), { advance: BigInt(body.advanceMinor ?? "0"), invoices: (body.allocations ?? []).map(item => item.invoiceId) }];
  }));
  const operationOf = paymentOperations(db);
  const freed = live.flatMap(row => {
    const payment = row.kind === "advance" ? payments.get(String(row.document)) : undefined;
    const invoices = payment?.invoices.filter(invoice => corrected.has(invoice)) ?? [];
    const minor = payment ? -BigInt(String(row.minor)) - payment.advance : 0n;
    if (!invoices.length || minor <= 0n) return [];
    const operation = operationOf(String(row.document));
    return [{ contractId: String(row.contract_id), invoiceIds: [...new Set(invoices)].sort(), date: String(row.date), currency: String(row.currency),
      minor, ...operation ? { operation } : {} }];
  });
  // What the contract's advance has given since — set off against an invoice (review of small slice 3, finding 2) — takes
  // the overpayment first, the oldest first, by contract and currency: what was set off paid an invoice whose IVA is in 303.
  const spent = new Map<string, bigint>();
  for (const row of live) {
    const minor = BigInt(String(row.minor));
    if (minor > 0n) spent.set(`${String(row.contract_id)}\u0000${String(row.currency)}`, (spent.get(`${String(row.contract_id)}\u0000${String(row.currency)}`) ?? 0n) + minor);
  }
  return freed.flatMap(row => {
    const key = `${row.contractId}\u0000${row.currency}`;
    const taken = (spent.get(key) ?? 0n) < row.minor ? spent.get(key) ?? 0n : row.minor;
    spent.set(key, (spent.get(key) ?? 0n) - taken);
    return row.minor - taken > 0n ? [{ ...row, minor: (row.minor - taken).toString() }] : [];
  });
}

/**
 * Income without IVA (K1): for each receipt that pays an invoice holding Spanish IVA, the activity's income — the
 * receipt less the IVA share of what it paid. Empty while no such invoice is issued.
 */
export function ivaIncome(db: ImportDatabase, receipts: readonly { account: string; id: string; minor: string }[]) {
  const result = new Map<string, string>();
  if (!registerExists(db)) return result;
  // The IVA share of what a receipt pays is that of the invoice as its rectifying invoices left it (K1 audit): a line
  // with IVA taken off leaves the rest without IVA.
  const invoices = correctedIvaInvoices(db);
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
