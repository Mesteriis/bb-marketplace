// «Сколько должен клиент» — one read of the settlements register for every consumer: the forecast, the activity
// counters, the overview, «Кешфлоу» and the clients' registry. Read only; no register yet is no debt.
import type { ImportDatabase } from "../import.ts";
import { annulledInvoices } from "../invoices/annulled.ts";
import { domesticClients, readInvoiceCatalog, type InvoiceCatalog } from "../invoices/catalog.ts";
import { paymentUnlinksTable, settlementMovesTable, settlementPaymentsTable } from "./schema.ts";
import { settlementPayment } from "../../../core/settlements/contract.ts";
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
 * The client's money the register holds unallocated by `through` (inclusive; absent — every move), by contract and currency
 * (small slice 6): the advance — received and not set off against an invoice. With `from`, only what came in since then (the
 * money of a year's income), never more than is unallocated at `through`.
 * A later event never changes an earlier date: a payment's advance counts from the payment's date as far as the payment
 * declared it when linked; what a correction freed beyond that (the register reallocates it, still dated the payment's day)
 * counts from the day of that reallocation; a reversal from its own day; an offset or any other move from its date.
 */
export function clientExcess(db: ImportDatabase, through?: string, from?: string): ClientExcess[] {
  if (!registerExists(db)) return [];
  const domestic = domesticClients(db);
  // A contract in another currency whose advance came with a receipt in EUR (fx income, slice 3).
  const converted = new Set(convertedPayments(db).filter(row => row.advanceMinor !== "0").map(row => `${row.contractId}\u0000${row.currency}`));
  const moves = db.prepare(`SELECT id, client_id, contract_id, currency, date, invoice_id, document, minor, reverses
    FROM ${settlementMovesTable} ORDER BY rowid`).all();
  const documentOf = new Map(moves.map(row => [String(row.id), String(row.document)]));
  // A reversal is made on its day — a reallocation names it in its document, anything else is dated it.
  const dayOf = (row: Record<string, unknown>) => {
    const document = String(row.document);
    return document.startsWith('["reallocation"') ? (JSON.parse(document) as string[])[1] : String(row.date);
  };
  // The latest day a payment's moves were reversed (a correction freed part of it and the register reallocated it).
  const touched = new Map<string, string>();
  for (const row of moves) {
    const target = row.reverses === null ? undefined : documentOf.get(String(row.reverses));
    if (target && dayOf(row) > (touched.get(target) ?? "")) touched.set(target, dayOf(row));
  }
  // What each payment declared as the client's advance when it was linked: that much counts from the payment's date.
  const declared = new Map(db.prepare("SELECT id, json_extract(body, '$.advanceMinor') AS advance FROM ledger_settlement_payments").all()
    .map(row => [String(row.id), BigInt(String(row.advance ?? "0"))]));
  const left = new Map(declared);
  const pools = new Map<string, { clientId: string; contractId: string; currency: string; rest: bigint; came: bigint }>();
  const add = (row: Record<string, unknown>, minor: bigint, date: string) => {
    if (through !== undefined && date > through) return;
    const key = `${String(row.client_id)}\u0000${String(row.contract_id)}\u0000${String(row.currency)}`;
    const pool = pools.get(key) ?? { clientId: String(row.client_id), contractId: String(row.contract_id), currency: String(row.currency), rest: 0n, came: 0n };
    pool.rest -= minor;
    if (minor < 0n && (from === undefined || date >= from)) pool.came -= minor;
    pools.set(key, pool);
  };
  for (const row of moves) {
    if (row.invoice_id !== null) continue;
    const minor = BigInt(String(row.minor));
    const document = String(row.document);
    if (row.reverses !== null) add(row, minor, dayOf(row));
    else if (minor < 0n && declared.has(document)) {
      // The declared advance at the payment's date; what a later reallocation put beyond it, from the day it was made.
      const own = left.get(document)! < -minor ? left.get(document)! : -minor;
      left.set(document, left.get(document)! - own);
      if (own > 0n) add(row, -own, String(row.date));
      if (-minor > own) {
        const day = touched.get(document);
        add(row, minor + own, day && day > String(row.date) ? day : String(row.date));
      }
    } else add(row, minor, String(row.date));
  }
  return [...pools.values()].map(pool => ({ ...pool, minor: from === undefined || pool.came > pool.rest ? pool.rest : pool.came }))
    .filter(pool => pool.minor > 0n)
    .sort((a, b) => a.contractId.localeCompare(b.contractId) || a.currency.localeCompare(b.currency) || a.clientId.localeCompare(b.clientId))
    .map(pool => ({ contractId: pool.contractId, currency: pool.currency, minor: pool.minor.toString(), domestic: domestic(pool.clientId),
      ...pool.currency !== "EUR" && converted.has(`${pool.contractId}\u0000${pool.currency}`) ? { converted: true as const } : {} }));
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

/** The linked payments in EUR of invoices in another currency (fx income, slice 3): their records as stored. */
export function convertedPayments(db: ImportDatabase) {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(settlementPaymentsTable)) return [];
  const unlinked = db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(paymentUnlinksTable)
    ? `AND NOT EXISTS (SELECT 1 FROM ${paymentUnlinksTable} u WHERE u.payment_id=p.id)` : "";
  return db.prepare(`SELECT p.body FROM ${settlementPaymentsTable} p WHERE json_extract(p.body, '$.bank') IS NOT NULL ${unlinked} ORDER BY p.id`).all()
    .flatMap(row => {
      const payment = settlementPayment.parse(JSON.parse(String(row.body)));
      return payment.bank ? [{ ...payment, bank: payment.bank }] : [];
    });
}

/**
 * A receipt in EUR of invoices in another currency (fx income, slice 3; the owner's decision of 08.12.2026), by bank
 * operation: by cash its income is the euros the client's money came to — received plus the bank's fee — and the fee a
 * cost of its own. Its invoices are outside the EU (no IVA), and what it paid above them is the client's advance — income
 * of its day by cash as any advance. Unlinked: none.
 */
export function convertedReceipts(db: ImportDatabase) {
  const result = new Map<string, { incomeMinor: string; feeMinor: string }>();
  for (const payment of convertedPayments(db)) {
    result.set(`${payment.account}\u0000${payment.operationId}`, { incomeMinor: (BigInt(payment.bank.netMinor) + BigInt(payment.bank.feeMinor)).toString(),
      feeMinor: payment.bank.feeMinor });
  }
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
