// The moves of expenses between projects (and the general ledger): an expense's key is its project and its id, so the
// pin of an invoice to the filed 303 that took it in follows these moves (review 2 of the second queue, finding 1).
// Written by the move itself, in its transaction; moves made before this table existed are found once at start-up.
import type { ExpenseMove } from "../../../core/spain-tax/quarter.ts";
import { invoiceId } from "../../../core/spain-tax/invoices.ts";
import { requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const expenseMovesTable = "ledger_expense_moves";
export const expenseMovesTables = [expenseMovesTable] as const;
export const expenseMovesDdl = `
  CREATE TABLE IF NOT EXISTS ${expenseMovesTable} (
    sequence INTEGER PRIMARY KEY, from_key TEXT NOT NULL CHECK(length(from_key) > 0), to_key TEXT NOT NULL CHECK(length(to_key) > 0),
    at TEXT NOT NULL
  ) STRICT;`;

/** Logs a move, inside the caller's transaction. */
export function logExpenseMove(db: ImportDatabase, from: { projectId: string; expenseId: string }, to: { projectId: string; expenseId: string }) {
  db.exec(expenseMovesDdl);
  db.prepare(`INSERT INTO ${expenseMovesTable} (from_key, to_key, at) VALUES (?, ?, ?)`).run(invoiceId(from), invoiceId(to), new Date().toISOString());
}

export function expenseMoves(db: ImportDatabase): ExpenseMove[] {
  db.exec(expenseMovesDdl);
  return db.prepare(`SELECT from_key, to_key, at FROM ${expenseMovesTable} ORDER BY at, sequence`).all()
    .map(row => ({ from: String(row.from_key), to: String(row.to_key), at: String(row.at) }));
}

type FrozenRow = { key: string; expenseId: string; title: string; date: string; at: string };
/**
 * Moves made before the log existed: an invoice a fixed 303 names by a key no expense has any more (its moves logged since
 * followed) is the expense of the same id, supplier and date in another project — only when exactly one fits. Logged at the
 * quarter's fixing, once; a repeat finds nothing to do.
 */
export function recoverExpenseMoves(db: ImportDatabase, frozen: readonly FrozenRow[], moves: readonly ExpenseMove[],
  expenses: readonly { projectId: string; expenseId: string; supplier: string; date: string }[]) {
  const keys = new Set(expenses.map(row => invoiceId(row)));
  const ordered = [...moves].sort((a, b) => a.at.localeCompare(b.at));
  let added = 0;
  for (const row of frozen) {
    const now = ordered.reduce((current, move) => move.at >= row.at && move.from === current ? move.to : current, row.key);
    if (keys.has(now)) continue;
    const fits = expenses.filter(item => item.expenseId === row.expenseId && item.supplier === row.title && item.date === row.date);
    if (fits.length !== 1) continue;
    db.exec(expenseMovesDdl);
    db.prepare(`INSERT INTO ${expenseMovesTable} (from_key, to_key, at) VALUES (?, ?, ?)`).run(now, invoiceId(fits[0]), row.at);
    added++;
  }
  return added;
}

/** Backup check: every row names two different keys of the form `project\\0expense` and a time. */
export function verifyExpenseMoveRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT from_key, to_key, at FROM main.${expenseMovesTable}`).all()) {
    const from = String(row.from_key);
    const to = String(row.to_key);
    requireIntegrity(from !== to && from.split("\u0000").length === 2 && to.split("\u0000").length === 2 && !Number.isNaN(Date.parse(String(row.at))));
  }
}
