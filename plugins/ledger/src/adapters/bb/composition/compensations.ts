import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { expense, generalExpenseProject, original } from "../../../core/expenses/contracts.ts";
import type { openExpenseStore } from "../expenses/store.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";

const selection = z.strictObject({
  projectId: expense.shape.projectId, expenseId: expense.shape.id, receiptId: original.shape.id,
  minor: expense.shape.minor, currency: expense.shape.currency,
});
const amount = z.strictObject({ minor: expense.shape.minor, currency: expense.shape.currency });
const claim = selection.extend({ receiptName: original.shape.name, status: z.enum(["pending", "confirmed"]) });

export function registerCompensations(bb: BbPluginApi, db: ImportDatabase, expenses: ReturnType<typeof openExpenseStore>) {
  db.exec(`CREATE TABLE IF NOT EXISTS ledger_confirmed_compensations (
    project_id TEXT NOT NULL, expense_id TEXT NOT NULL, receipt_id TEXT NOT NULL,
    minor TEXT NOT NULL, currency TEXT NOT NULL, confirmed_at TEXT NOT NULL,
    PRIMARY KEY (project_id, expense_id, receipt_id),
    FOREIGN KEY (project_id, receipt_id) REFERENCES ledger_expense_originals(project_id, id)
  ) STRICT`);
  const lookup = db.prepare("SELECT minor,currency FROM ledger_confirmed_compensations WHERE project_id=? AND expense_id=? AND receipt_id=?");
  const insert = db.prepare("INSERT INTO ledger_confirmed_compensations VALUES (?, ?, ?, ?, ?, ?)");
  const expenseById = db.prepare("SELECT details FROM ledger_expenses WHERE project_id=? AND id=?");

  function compensation(projectId: string, expenseId: string, receipt: { id: string; name: string }) {
    const row = expenseById.get(projectId, expenseId);
    if (!row) throw new Error("Исходный расход не найден.");
    const source = expense.parse(JSON.parse(String(row.details)));
    const prior = lookup.get(projectId, expenseId, receipt.id);
    // A prior confirmation stays bound to the values confirmed with this receipt.
    const { minor, currency } = prior ? amount.parse(prior) : source;
    return claim.parse({ projectId, expenseId, receiptId: receipt.id, receiptName: receipt.name,
      minor, currency, status: prior ? "confirmed" : "pending" });
  }

  bb.rpc.register(defineRpcContract({
    "expenses.compensations": { input: z.strictObject({ projectId: expense.shape.projectId, expenseId: expense.shape.id }), output: z.array(claim) },
    "expenses.confirmCompensation": { input: selection, output: claim },
  }), {
    "expenses.compensations": ({ projectId, expenseId }) => {
      if (projectId === generalExpenseProject) return [];
      const result = [];
      for (const receipt of expenses.readOriginals(projectId, [expenseId])) {
        if (receipt.kind === "receipt") result.push(compensation(projectId, expenseId, receipt));
      }
      return result;
    },
    "expenses.confirmCompensation": input => registryTransaction(db, () => {
      const { projectId, expenseId, receiptId, minor, currency } = input;
      if (projectId === generalExpenseProject) {
        throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Общий расход не компенсируется клиентом." });
      }
      for (const receipt of expenses.readOriginals(projectId, [expenseId])) {
        if (receipt.kind !== "receipt" || receipt.id !== receiptId) continue;
        const current = compensation(projectId, expenseId, receipt);
        if (current.minor !== minor || current.currency !== currency) {
          throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Сумма или валюта отличаются от сохранённой записи расхода по чеку." });
        }
        if (current.status === "pending") insert.run(projectId, expenseId, receiptId, minor, currency, new Date().toISOString());
        return compensation(projectId, expenseId, receipt);
      }
      throw new experimental_PluginRpcRefusal({ code: "not_found", message: "Чек расхода не найден." });
    }),
  });
}
