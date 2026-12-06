// The moves of expenses between projects (and the general ledger): an expense's key is its project and its id, so the
// pin of an invoice to the filed 303 that took it in follows these moves (review 2 of the second queue, finding 1).
// Written by the move itself, in its transaction. Moves made before it are not guessed: the filed lists name an expense
// by its id, which a move keeps.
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

/** A row of the log that is sound: two different keys of the form `project\0expense` and a time. */
export function soundExpenseMove(row: Record<string, unknown>) {
  const from = String(row.from_key);
  const to = String(row.to_key);
  return from !== to && from.split("\u0000").length === 2 && to.split("\u0000").length === 2 && !Number.isNaN(Date.parse(String(row.at)));
}

/** Backup check (on restore): every row is sound — a copy holds only sound rows (`capture` leaves the others out). */
export function verifyExpenseMoveRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT from_key, to_key, at FROM main.${expenseMovesTable}`).all()) requireIntegrity(soundExpenseMove(row));
}
