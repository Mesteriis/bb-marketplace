// The settlements register over the plugin's tables: the documents read as `SettlementDocument`s, posting (only the
// missing moves are written, never updated or deleted), the integrity check and the reads. Posting the whole set is the
// initial fill too: on an empty or a filled profile, as often as needed.
import { checkRegister, correctionsOf, postingOf, type StoredMove } from "../../../core/settlements/corrections.ts";
import {
  advanceOffset, legacyTerms, legacyUnlink, numberDecision, paymentUnlink, settlementPayment, settlementRepair, type NumberDecision,
} from "../../../core/settlements/contract.ts";
import { SettlementError } from "../../../core/settlements/payment.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { movesOf, retiredDocuments, type Move, type SettlementDocument } from "../../../core/settlements/posting.ts";
import { decisionFilter, numberIdentity, numberKey, waitingBesidePair, type NumberChoice } from "../../../core/settlements/numbers.ts";
import type { ImportDatabase } from "../import.ts";
import { dataVersion } from "../data-version.ts";
import { importedInvoiceId, issuedInvoiceId, readInvoiceCatalog, type InvoiceCatalog } from "../invoices/catalog.ts";
import { invoiceTablesDdl } from "../invoices/schema.ts";
import { withoutVat } from "../invoices/billing-vat.ts";
import { clientExcess } from "./receivables.ts";
import { incomeCriterionOf } from "../irpf/criterion.ts";
import { ledgerDay } from "../../../core/settlements/ledger-day.ts";
import {
  advanceOffsetsTable, legacyTermsTable, legacyUnlinksTable, moveOf, paymentUnlinksTable, settlementMovesTable, settlementPaymentsTable, settlementRepairsTable, settlementTablesDdl,
  numberDecisionsTable,
} from "./schema.ts";
import { parseBody } from "../parsed-body.ts";

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

/** Creates the invoice and register tables (idempotent). */
export function openSettlementTables(db: ImportDatabase) {
  db.exec(invoiceTablesDdl);
  db.exec(settlementTablesDdl);
}

/** The month invoice a receipt of the earlier reconciliation names; a receipt that is not JSON names none. */
function receiptIssued(value: unknown): { contractId: string; month: string; version: number } | undefined {
  try {
    const parsed = JSON.parse(String(value)) as { issued?: { contractId: string; month: string; version: number } } | null;
    return parsed && typeof parsed === "object" ? parsed.issued : undefined;
  } catch {
    return undefined;
  }
}

/** A receipt number as the earlier reconciliation stored it: a whole number bound from JavaScript may read as REAL. */
function receiptNumber(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) ? String(value) : String(value);
}

/** The owner's last word for each number in conflict. */
export function numberDecisions(db: ImportDatabase) {
  const result = new Map<string, NumberDecision>();
  if (!tableExists(db, numberDecisionsTable)) return result;
  for (const row of db.prepare(`SELECT number_key, body FROM ${numberDecisionsTable} ORDER BY rowid`).all()) {
    result.set(String(row.number_key), numberDecision.parse(JSON.parse(String(row.body))));
  }
  return result;
}

/**
 * Every document of the register as it stands, with the invoices it was read from. `choices` — the owner's word on
 * conflicts of numbers as it would be (a preview); the stored one otherwise.
 */
export function settlementDocuments(db: ImportDatabase, catalog: InvoiceCatalog = readInvoiceCatalog(db),
  choices: ReadonlyMap<string, NumberChoice> = new Map([...numberDecisions(db)].map(([key, row]) => [key, row.choice]))) {
  const documents: SettlementDocument[] = [];
  /** Receipts the earlier reconciliation matched to an invoice Ledger does not hold (its archive not loaded): no document of
   *  the register, read by the books as a receipt of the activity (K2b). */
  const orphans: { account: string; operationId: string; date: string; netMinor: string; feeMinor: string; currency: string;
    description: string; number: string }[] = [];
  const byId = new Map(catalog.invoices.map(row => [row.id, row]));
  const unassigned: string[] = [];
  // One number, two invoices (core/settlements/numbers.ts): the same document is replaced; different ones conflict.
  let positions: Map<string, number> | null = null;
  const postedAt = (id: string) => {
    positions ??= tableExists(db, settlementMovesTable) ? new Map(db.prepare(`SELECT base, min(rowid) AS at FROM ${settlementMovesTable}
      WHERE kind='invoice' GROUP BY base`).all().map(row => [String(row.base), Number(row.at)])) : new Map<string, number>();
    return positions.get(JSON.stringify(["invoice", id])) ?? null;
  };
  const numbers = numberIdentity(catalog.invoices.filter(row => row.state === "issued").map(row => ({ id: row.id, source: row.source,
    contractId: row.contractId, year: row.year, number: row.number, currency: row.currency, totalMinor: row.totalMinor, issuedOn: row.issuedOn,
    series: row.source !== "imported" && row.reference !== undefined, outOfSeries: row.outOfSeries === true })),
  choices, postedAt);
  for (const invoice of catalog.invoices) {
    if (invoice.state === "draft") continue;
    const scope = invoice.clientId && invoice.contractId ? { clientId: invoice.clientId, contractId: invoice.contractId, currency: invoice.currency } : null;
    if (!scope) unassigned.push(invoice.id);
    const replaced = numbers.replaced.get(invoice.id);
    const held = numbers.held.get(invoice.id);
    // Rectified to zero (K1c): its corrections already took the whole total — no void move beside them.
    const voided = replaced ? { id: replaced.by, on: replaced.on } : invoice.voided && !invoice.voided.byRectifications
      ? { id: invoice.voided.id, on: invoice.voided.on } : undefined;
    const replacedBy = replaced?.by ?? held ?? invoice.replacedBy;
    const corrections = (invoice.rectifications ?? []).map(row => ({ id: row.id, on: row.on, minor: row.amountMinor }));
    documents.push({ kind: "invoice", id: invoice.id, scope, date: invoice.issuedOn, totalMinor: invoice.totalMinor,
      ...voided ? { voided } : {}, ...replacedBy ? { replacedBy } : {}, ...held ? { held: true as const } : {},
      ...corrections.length ? { corrections } : {} });
  }
  if (tableExists(db, "ledger_bank_payments") && tableExists(db, "ledger_bank_operations")) {
    const terms = new Map(tableExists(db, legacyTermsTable) ? db.prepare(`SELECT account, id, body FROM ${legacyTermsTable}`).all()
      .map(row => [`${String(row.account)}\u0000${String(row.id)}`, legacyTerms.parse(JSON.parse(String(row.body)))]) : []);
    const unlinks = new Map(tableExists(db, legacyUnlinksTable) ? db.prepare(`SELECT account, id, body FROM ${legacyUnlinksTable}`).all()
      .map(row => [`${String(row.account)}\u0000${String(row.id)}`, legacyUnlink.parse(JSON.parse(String(row.body)))]) : []);
    for (const row of db.prepare(`SELECT p.account, p.id, p.archive, p.year, p.number, p.net_minor, p.fee_minor, p.receipt, b.date, b.currency, b.description
      FROM ledger_bank_payments p JOIN ledger_bank_operations b USING (account, id) ORDER BY p.account, p.id`).all()) {
      const issued = receiptIssued(row.receipt);
      const invoiceId = issued ? issuedInvoiceId(issued)
        : importedInvoiceId({ archive: String(row.archive), year: Number(row.year), number: receiptNumber(row.number) });
      const opKey = `${String(row.account)}\u0000${String(row.id)}`;
      if (!byId.has(invoiceId)) {
        if (!unlinks.has(opKey)) orphans.push({ account: String(row.account), operationId: String(row.id), date: String(row.date),
          netMinor: String(row.net_minor), feeMinor: String(row.fee_minor), currency: String(row.currency),
          description: String(row.description), number: `${Number(row.year)}/${receiptNumber(row.number)}` });
        continue;
      }
      const split = terms.get(opKey);
      const unlink = unlinks.get(opKey);
      documents.push({ kind: "legacy_payment", account: String(row.account), operationId: String(row.id), invoiceId: split?.invoiceId ?? invoiceId, date: String(row.date),
        netMinor: String(row.net_minor), feeMinor: String(row.fee_minor),
        ...split ? { terms: { allocatedMinor: split.allocatedMinor, advanceMinor: split.advanceMinor } } : {},
        ...unlink ? { unlinked: { id: unlink.id, on: unlink.on } } : {} });
    }
  }
  if (tableExists(db, settlementPaymentsTable)) {
    const unlinks = new Map(db.prepare(`SELECT payment_id, body FROM ${paymentUnlinksTable}`).all()
      .map(row => [String(row.payment_id), parseBody(paymentUnlink, row.body)]));
    for (const row of db.prepare(`SELECT body FROM ${settlementPaymentsTable} ORDER BY id`).all()) {
      const payment = parseBody(settlementPayment, row.body);
      const unlink = unlinks.get(payment.id);
      documents.push({ kind: "payment", id: payment.id, clientId: payment.clientId, contractId: payment.contractId, currency: payment.currency,
        account: payment.account, operationId: payment.operationId, date: payment.date, feeMinor: payment.feeMinor,
        allocations: payment.allocations, advanceMinor: payment.advanceMinor, ...unlink ? { unlinked: { id: unlink.id, on: unlink.on } } : {} });
    }
    for (const row of db.prepare(`SELECT body FROM ${advanceOffsetsTable} ORDER BY id`).all()) {
      const offset = parseBody(advanceOffset, row.body);
      documents.push({ kind: "offset", id: offset.id, clientId: offset.clientId, contractId: offset.contractId, currency: offset.currency,
        date: offset.on, invoiceId: offset.invoiceId, minor: offset.minor });
    }
  }
  return { documents, orphans, unassigned, duplicates: numbers.duplicates, conflicts: numbers.conflicts, catalog,
    outOfDebt: new Set([...numbers.replaced.keys(), ...numbers.held.keys()]) };
}

/**
 * Invoices the register keeps out of the debt by its word on numbers: a copy of the same document (a duplicate), the
 * side the owner did not choose in a conflict, the held side of a conflict not decided yet. The IVA forms take the
 * same word (tax audit 15): one document counts once.
 */
export function invoicesOutOfDebt(db: ImportDatabase): ReadonlySet<string> {
  return settlementDocuments(db).outOfDebt;
}

export function expectedMoves(documents: readonly SettlementDocument[]): Move[] {
  return movesOf(documents).moves;
}

/** The stored register in insertion order within a day; empty before the tables exist. */
export function storedMoves(db: ImportDatabase, filter: { clientId?: string; contractId?: string; currency?: string; invoiceId?: string } = {}): StoredMove[] {
  if (!tableExists(db, settlementMovesTable)) return [];
  return db.prepare(`SELECT id, client_id, contract_id, currency, date, kind, invoice_id, document, minor, reverses, base FROM ${settlementMovesTable}
    WHERE (? IS NULL OR client_id=?) AND (? IS NULL OR contract_id=?) AND (? IS NULL OR currency=?) AND (? IS NULL OR invoice_id=?)
    ORDER BY date, rowid`).all(...[filter.clientId, filter.contractId, filter.currency, filter.invoiceId].flatMap(value => [value ?? null, value ?? null]))
    .map(moveOf);
}

/** Every stored move in insertion order: the order corrections read the move in force from. */
function insertionOrder(db: ImportDatabase): StoredMove[] {
  if (!tableExists(db, settlementMovesTable)) return [];
  return db.prepare(`SELECT id, client_id, contract_id, currency, date, kind, invoice_id, document, minor, reverses, base
    FROM ${settlementMovesTable} ORDER BY rowid`).all().map(moveOf);
}

function writer(db: ImportDatabase, postedAt: string) {
  const insert = db.prepare(`INSERT INTO ${settlementMovesTable}
    (id, client_id, contract_id, currency, date, kind, invoice_id, document, minor, reverses, posted_at, base) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  return (move: StoredMove) => insert.run(move.id, move.clientId, move.contractId, move.currency, move.date, move.kind, move.invoiceId,
    move.document, move.minor, move.reverses, postedAt, move.base);
}

/**
 * Posts every document: writes the moves of bases the register never had. A base already there is never rewritten,
 * even if its document now gives another move — the check shows that and a correction confirmed by the owner fixes
 * it. Returns how many moves were written.
 */
const posted = new WeakMap<object, string>();
const checked = new WeakMap<object, { version: string; check: ReturnType<typeof computeCheck> }>();

export function postSettlements(db: ImportDatabase, postedAt: string) {
  openSettlementTables(db);
  // Nothing changed since the last posting that wrote nothing: there is nothing to post (tech audit 23).
  if (posted.get(db) === dataVersion(db)) return 0;
  const written = postOnce(db, postedAt);
  if (!written) posted.set(db, dataVersion(db));
  return written;
}

function postOnce(db: ImportDatabase, postedAt: string) {
  const { documents } = settlementDocuments(db);
  const distribution = movesOf(documents);
  const { moves } = postingOf(insertionOrder(db), distribution.moves, postedAt.slice(0, 10), retiredDocuments(documents),
    new Set(distribution.overbooked));
  const write = writer(db, postedAt);
  for (const move of moves) write(move);
  return moves.length;
}

/** «Регистр = пересчёт из документов»: missing, extra, changed moves and invoices paid beyond their amount; repairs nothing. */
export function checkSettlements(db: ImportDatabase) {
  // A read: kept per database version, recomputed only after a change (tech audit 23).
  const version = dataVersion(db);
  const memo = checked.get(db);
  if (memo && memo.version === version) return memo.check;
  const check = computeCheck(db);
  checked.set(db, { version, check });
  return check;
}

/** The client's money the register holds unallocated today, any client (small slice 6); absent when there is none. */
function excessToday(db: ImportDatabase) {
  // The year of the plugin's day (Madrid), not of UTC (small slice 7, item 5).
  const accrual = incomeCriterionOf(db, Number(ledgerDay().slice(0, 4))) === "accrual";
  const rows = clientExcess(db).map(row => accrual ? { ...row, accrual } : row);
  return rows.length ? { clientExcess: rows } : {};
}

function computeCheck(db: ImportDatabase) {
  const { documents, unassigned, duplicates, conflicts, catalog } = settlementDocuments(db);
  const stored = insertionOrder(db);
  const { moves, unassigned: payments } = movesOf(documents);
  const register = checkRegister(stored, moves);
  // A conflict of numbers the owner has not decided is a discrepancy: one of the two invoices is not in the debt.
  const open = conflicts.filter(row => row.choice === null);
  const doubleLinked = doubleLinkedOperations(db);
  return { ...register, ok: register.ok && !open.length && !doubleLinked.length, doubleLinked, conflicts, unassigned, unassignedPayments: payments, withoutVat: withoutVat(db, catalog),
    duplicates, moves: stored.length, ...excessToday(db) };
}

/**
 * Bank operations linked twice (tech audit 16): an active link of the distribution and a standing link of the earlier
 * reconciliation for the same operation — what an earlier version writes after a rollback. `account:id`.
 */
export function doubleLinkedOperations(db: ImportDatabase) {
  if (!tableExists(db, settlementPaymentsTable) || !tableExists(db, "ledger_bank_payments")) return [];
  return db.prepare(`SELECT DISTINCT p.account, p.operation_id AS id FROM ${settlementPaymentsTable} p JOIN ledger_bank_payments b
      ON b.account=p.account AND b.id=p.operation_id
    WHERE NOT EXISTS (SELECT 1 FROM ${paymentUnlinksTable} u WHERE u.payment_id=p.id) ORDER BY p.account, p.operation_id`).all()
    .filter(row => !(tableExists(db, legacyUnlinksTable) && db.prepare(`SELECT 1 FROM ${legacyUnlinksTable} WHERE account=? AND id=?`)
      .get(String(row.account), String(row.id)))).map(row => `${String(row.account)}:${String(row.id)}`);
}

/** How many discrepancies wait for the owner (every consumer of the debt warns while there are any). */
export function pendingSettlements(db: ImportDatabase) {
  if (!tableExists(db, settlementMovesTable)) return 0;
  const check = checkSettlements(db);
  return check.missing.length + check.changed.length + check.extra.length + check.negative.length
    + check.conflicts.filter(row => row.choice === null).length + check.doubleLinked.length;
}

export const waitingCorrection = "По этому клиенту ждёт исправления расхождение: сначала проведите исправление («Счета» → «Документы и взаиморасчёты»).";

/**
 * The one guard before a write to the register for a client or contract (K1c review): what posting alone can write is
 * posted first; then, while a discrepancy of the client or contract waits for the owner's correction (a move missing,
 * changed or extra that only a correction fixes, a negative rest, explicit shares above an invoice's amount, a conflict
 * of numbers not decided), the operation is
 * refused. `own` — invoices the operation itself settles (the pair of a word on a number); their discrepancy is its own.
 * A word on a number is not held by another conflict of numbers (`numbers: false`): conflicts are decided one by one.
 */
export function requireReconciled(db: ImportDatabase, scope: { clientId: string | null; contractId: string | null }, at: string,
  own: ReadonlySet<string> = new Set(), numbers = true) {
  if (!tableExists(db, settlementMovesTable)) return;
  postSettlements(db, at);
  const { documents, conflicts } = settlementDocuments(db);
  const clientOf = new Map(documents.flatMap(row => row.kind === "invoice" && row.scope ? [[row.id, row.scope.clientId] as const] : []));
  const contracts = scope.contractId ? [scope.contractId] : [...new Set(documents.flatMap(row => row.kind === "invoice" && row.scope
    && row.scope.clientId === scope.clientId ? [row.scope.contractId] : []))];
  const scopeOf = new Map(documents.flatMap(row => row.kind === "invoice" && row.scope ? [[row.id, row.scope] as const] : []));
  const inScope = (id: string) => {
    const row = scopeOf.get(id);
    return !!row && !own.has(id) && (row.contractId === scope.contractId || row.clientId === scope.clientId);
  };
  const waits = contracts.some(contractId => waitingBesidePair(insertionOrder(db), expectedMoves(documents), own, { clientId: scope.clientId, contractId }).length)
    || movesOf(documents).overbooked.some(inScope)
    || numbers && conflicts.some(row => row.choice === null && !own.has(row.ledger.id)
      && (row.contractId === scope.contractId || clientOf.get(row.ledger.id) === scope.clientId || clientOf.get(row.imported.id) === scope.clientId));
  // A bank operation linked twice holds every write of the client until the owner unlinks one of them (tech audit 16).
  const double = new Set(doubleLinkedOperations(db));
  const doubleHere = double.size > 0 && tableExists(db, settlementPaymentsTable) && db.prepare(`SELECT account, operation_id, body FROM ${settlementPaymentsTable}`).all()
    .some(row => double.has(`${String(row.account)}:${String(row.operation_id)}`) && (JSON.parse(String(row.body)) as { clientId: string }).clientId === scope.clientId);
  if (waits || doubleHere) throw new SettlementError("conflict", waitingCorrection);
}

/** A correction is dated the day it is posted: never later than today. */
export function requireRepairDay(on: string, today: string) {
  if (on > today) throw new SettlementError("invalid", "Исправление датируется днём проведения: дата не может быть позже сегодняшней.");
}

/** The owner's word on a conflict of numbers, before confirming: the moves it posts for the two invoices and their payments. */
export function previewNumberDecision(db: ImportDatabase, input: { contractId: string; year: number; number: string; choice: NumberChoice }, on: string) {
  const key = numberKey(input.contractId, input.year, input.number);
  const conflict = settlementDocuments(db).conflicts.find(row => numberKey(row.contractId, row.year, row.number) === key);
  if (!conflict) throw new SettlementError("not_found", "Конфликта номеров для этого счёта нет.");
  // A Ledger invoice numbered by the series is never pushed out by a carried-over one: it is corrected only by a rectifying invoice.
  const own = readInvoiceCatalog(db).invoices.find(row => row.id === conflict.ledger.id);
  if (input.choice === "imported" && own?.reference) {
    throw new SettlementError("conflict", `Счёт ${own.reference} выпущен по серии Ledger: перенесённый его не заменяет — исправление только исправительным счётом.`);
  }
  const stored = insertionOrder(db);
  // Every invoice of the number: the Ledger one and each carried over with it.
  const pair = new Set(settlementDocuments(db).conflicts.filter(row => numberKey(row.contractId, row.year, row.number) === key)
    .flatMap(row => [row.ledger.id, row.imported.id]));
  // Another discrepancy of the client or contract waiting for the owner comes first (the one guard, without posting:
  // a preview writes nothing; the word's write posts first through requireReconciled).
  const now = settlementDocuments(db).documents;
  const clientId = now.flatMap(row => row.kind === "invoice" && pair.has(row.id) && row.scope ? [row.scope.clientId] : [])[0] ?? null;
  if (waitingBesidePair(stored, expectedMoves(now), pair, { clientId, contractId: conflict.contractId }).length) {
    throw new SettlementError("conflict", waitingCorrection);
  }
  const choices = new Map([...numberDecisions(db)].map(([saved, row]) => [saved, row.choice]));
  choices.set(key, input.choice);
  const { documents } = settlementDocuments(db, undefined, choices);
  const expected = expectedMoves(documents);
  const { steps, moves } = correctionsOf(stored, expected, on, "number", retiredDocuments(documents), decisionFilter(stored, expected, pair));
  return { conflict, key, steps, moves, token: sha256(JSON.stringify(["number-decision-v1", key, input.choice, on, moves])) };
}

/** Applies the previewed word: its moves (document = the request) and the word itself; the earlier word stays in history. */
export function applyNumberDecision(db: ImportDatabase, input: { requestId: string; contractId: string; year: number; number: string;
  choice: NumberChoice; on: string; token: string; actor: string; at: string }) {
  openSettlementTables(db);
  const done = db.prepare(`SELECT body FROM ${numberDecisionsTable} WHERE id=?`).get(input.requestId);
  if (done) {
    const saved = numberDecision.parse(JSON.parse(String(done.body)));
    if (saved.token === input.token) return saved;
    throw new SettlementError("conflict", "Этот запрос уже провёл другое решение.");
  }
  {
    const conflict = settlementDocuments(db).conflicts.find(row => numberKey(row.contractId, row.year, row.number) === numberKey(input.contractId, input.year, input.number));
    if (conflict) requireReconciled(db, { clientId: null, contractId: conflict.contractId }, input.at, new Set(settlementDocuments(db).conflicts
      .filter(row => numberKey(row.contractId, row.year, row.number) === numberKey(input.contractId, input.year, input.number)).flatMap(row => [row.ledger.id, row.imported.id])), false);
  }
  const preview = previewNumberDecision(db, input, input.on);
  if (preview.token !== input.token) throw new SettlementError("conflict", "Предпросмотр решения устарел: посмотрите его снова.");
  const write = writer(db, input.at);
  for (const move of preview.moves) write({ ...move, document: move.document === "number" ? input.requestId : move.document });
  const record = numberDecision.parse({ id: input.requestId, contractId: input.contractId, year: input.year, number: preview.conflict.number,
    choice: input.choice, ledgerId: preview.conflict.ledger.id, importedId: preview.conflict.imported.id, on: input.on, token: input.token,
    steps: preview.steps.length, recordedAt: input.at, recordedBy: input.actor });
  db.prepare(`INSERT INTO ${numberDecisionsTable} (id, number_key, body) VALUES (?, ?, ?)`).run(record.id, preview.key, JSON.stringify(record));
  postSettlements(db, input.at);
  return record;
}

/** The correction a discrepancy needs, as the owner sees it before confirming; the token covers exactly these moves. */
export function previewRepair(db: ImportDatabase, on: string) {
  const { documents } = settlementDocuments(db);
  const { steps, moves } = correctionsOf(insertionOrder(db), expectedMoves(documents), on, "repair", retiredDocuments(documents));
  return { steps, moves: moves.length, token: sha256(JSON.stringify(["settlement-repair-v1", on, moves])) };
}

/** Applies the previewed correction: reversals and moves as they are now; nothing written before changes. */
export function applyRepair(db: ImportDatabase, input: { requestId: string; on: string; token: string; actor: string; at: string }) {
  const done = db.prepare(`SELECT body FROM ${settlementRepairsTable} WHERE id=?`).get(input.requestId);
  if (done) {
    const saved = settlementRepair.parse(JSON.parse(String(done.body)));
    if (saved.token === input.token && saved.on === input.on) return saved;
    throw new SettlementError("conflict", "Этот запрос уже провёл другое исправление.");
  }
  if (previewRepair(db, input.on).token !== input.token) throw new SettlementError("conflict", "Предпросмотр исправления устарел: посмотрите его снова.");
  const { documents } = settlementDocuments(db);
  const { steps, moves } = correctionsOf(insertionOrder(db), expectedMoves(documents), input.on, input.requestId, retiredDocuments(documents));
  const write = writer(db, input.at);
  for (const move of moves) write(move);
  const record = settlementRepair.parse({ id: input.requestId, on: input.on, token: input.token, steps: steps.length,
    recordedAt: input.at, recordedBy: input.actor });
  db.prepare(`INSERT INTO ${settlementRepairsTable} (id, body) VALUES (?, ?)`).run(record.id, JSON.stringify(record));
  return record;
}
