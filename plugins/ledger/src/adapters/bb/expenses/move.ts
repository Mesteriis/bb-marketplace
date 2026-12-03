import type { Expense } from "../../../core/expenses/contracts.ts";
import type { ImportDatabase } from "../import.ts";
import { marksTable } from "./marks.ts";

/**
 * Moves an expense to another project or the general ledger with its originals, marks and earlier receipt
 * confirmations; their ids stay. The caller holds the transaction and has checked that nothing holds the expense.
 */
export function moveExpense(db: ImportDatabase, from: string, value: Expense) {
  const { projectId: to, id } = value;
  db.exec("PRAGMA defer_foreign_keys = ON");
  db.prepare("INSERT INTO ledger_expenses VALUES (?, ?, ?)").run(to, id, JSON.stringify(value));
  db.prepare(`UPDATE ledger_expense_originals SET project_id=?, details=json_set(details, '$.projectId', ?)
    WHERE project_id=? AND expense_id=?`).run(to, to, from, id);
  db.prepare(`UPDATE ${marksTable} SET project_id=? WHERE project_id=? AND expense_id=?`).run(to, from, id);
  db.prepare("UPDATE ledger_confirmed_compensations SET project_id=? WHERE project_id=? AND expense_id=?").run(to, from, id);
  db.prepare("DELETE FROM ledger_expenses WHERE project_id=? AND id=?").run(from, id);
}
