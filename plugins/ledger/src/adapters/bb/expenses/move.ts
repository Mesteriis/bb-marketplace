import type { Expense } from "../../../core/expenses/contracts.ts";
import type { ImportDatabase } from "../import.ts";
import { marksTable } from "./marks.ts";
import { spainInvoicesTable } from "../spain-tax/schema.ts";
import { irpfAssetsTable } from "../irpf/schema.ts";
import { invoiceId } from "../../../core/spain-tax/invoices.ts";
import { logExpenseMove } from "../spain-tax/expense-moves.ts";

/**
 * Moves an expense to another project or the general ledger with its originals, marks and earlier receipt
 * confirmations, and with the owner's tax decisions on it (the IVA regime of its invoice, the fixed asset it became);
 * their ids stay. The caller holds the transaction and has checked that nothing holds the expense.
 */
const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

export function moveExpense(db: ImportDatabase, from: string, value: Expense) {
  const { projectId: to, id } = value;
  db.exec("PRAGMA defer_foreign_keys = ON");
  db.prepare("INSERT INTO ledger_expenses VALUES (?, ?, ?)").run(to, id, JSON.stringify(value));
  db.prepare(`UPDATE ledger_expense_originals SET project_id=?, details=json_set(details, '$.projectId', ?)
    WHERE project_id=? AND expense_id=?`).run(to, to, from, id);
  db.prepare(`UPDATE ${marksTable} SET project_id=? WHERE project_id=? AND expense_id=?`).run(to, from, id);
  db.prepare("UPDATE ledger_confirmed_compensations SET project_id=? WHERE project_id=? AND expense_id=?").run(to, from, id);
  // The tax decisions follow the expense: keyed by project and expense, they would stay behind under the old project.
  if (tableExists(db, spainInvoicesTable)) {
    db.prepare(`UPDATE ${spainInvoicesTable} SET id=?, body=json_set(body, '$.projectId', ?) WHERE id=?`)
      .run(invoiceId({ projectId: to, expenseId: id }), to, invoiceId({ projectId: from, expenseId: id }));
  }
  if (tableExists(db, irpfAssetsTable)) {
    db.prepare(`UPDATE ${irpfAssetsTable} SET body=json_set(body, '$.source.projectId', ?)
      WHERE json_extract(body, '$.source.projectId')=? AND json_extract(body, '$.source.expenseId')=?`).run(to, from, id);
  }
  db.prepare("DELETE FROM ledger_expenses WHERE project_id=? AND id=?").run(from, id);
  // The pin of its invoice to a filed 303 follows the expense (its key changed): logged in the same transaction.
  logExpenseMove(db, { projectId: from, expenseId: id }, { projectId: to, expenseId: id });
}
