import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import {
  CompensationError, compensationTotals, requestCompensation, revertCompensation, settleCompensation, withdrawCompensation,
  type BankLink,
} from "../../../core/expenses/compensation.ts";
import { generalExpenseProject, type Expense, type Original } from "../../../core/expenses/contracts.ts";
import { expenseMarkSchemas, type ExpenseLedgerRow } from "../../../core/expenses/marks-contract.ts";
import { openExpenseMarks, type StoredMarks } from "../expenses/marks.ts";
import { moveExpense } from "../expenses/move.ts";
import type { openExpenseStore } from "../expenses/store.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";

type Key = { projectId: string; expenseId: string };

function refuse(code: "invalid" | "not_found" | "conflict", message: string): never {
  throw new experimental_PluginRpcRefusal({ code, message });
}

const lockedMessage = "Трата вошла в подтверждённый расчёт: её нельзя изменить или перенести.";

/** The owner's expense marks: compensation, spent debit, corrections and moves. */
export function registerExpenseMarks(bb: BbPluginApi, db: ImportDatabase, expenses: ReturnType<typeof openExpenseStore>) {
  const marks = openExpenseMarks(db);
  // Read when used: the registry or the bank tables may be unavailable while expenses still work.
  const record = { get: (kind: string, id: string) =>
    db.prepare("SELECT 1 FROM ledger_registry_records WHERE kind=? AND id=?").get(kind, id) };
  const operation = { get: (account: string, id: string) =>
    db.prepare("SELECT minor FROM ledger_bank_operations WHERE account=? AND id=?").get(account, id) };

  function row(value: Expense, originals: readonly Original[]): ExpenseLedgerRow {
    const { stored, compensation, locked } = marks.view({ projectId: value.projectId, expenseId: value.id });
    return { expense: value, originals: [...originals], spent: stored.spent ?? null, compensation, locked };
  }

  function current(key: Key) {
    const value = expenses.find(key.projectId, key.expenseId) ?? refuse("not_found", "Трата не найдена.");
    return row(value, expenses.listOriginals(key.projectId, key.expenseId));
  }

  function requireOperation(link: BankLink, sign: "debit" | "credit") {
    const found = operation.get(link.account, link.operationId) ?? refuse("not_found", "Операция выписки не найдена.");
    const minor = BigInt(String(found.minor));
    if (sign === "debit" ? minor >= 0n : minor <= 0n) {
      refuse("invalid", sign === "debit" ? "Связать можно только списание из выписки." : "Связать можно только поступление из выписки.");
    }
  }

  /** Applies a change to the stored marks inside one transaction and returns the row as it now reads. */
  function change(key: Key, apply: (row: ExpenseLedgerRow, stored: StoredMarks) => StoredMarks) {
    return registryTransaction(db, () => {
      const before = current(key);
      let next: StoredMarks;
      try {
        next = apply(before, marks.stored(key));
      } catch (error) {
        if (error instanceof CompensationError) refuse("conflict", error.message);
        throw error;
      }
      marks.save(key, next);
      return current(key);
    });
  }

  const withCompensation = (stored: StoredMarks, compensation: StoredMarks["compensation"]) =>
    ({ ...stored.spent ? { spent: stored.spent } : {}, compensation });

  bb.rpc.register(defineRpcContract(expenseMarkSchemas), {
    "expenses.compensationLedger"({ year }) {
      const originals = expenses.allOriginals();
      const rows = expenses.all().map(value => row(value, originals.filter(item =>
        item.projectId === value.projectId && item.expenseId === value.id)));
      const totals = compensationTotals(rows.map(item => ({ ...item.expense, compensation: item.compensation })), year);
      return { rows, totals };
    },
    "expenses.requestCompensation": ({ clientId, ...key }) => change(key, (now, stored) => {
      if (!record.get("client", clientId)) refuse("not_found", "Клиент не найден в реестре.");
      return withCompensation(stored, requestCompensation(now.compensation, clientId));
    }),
    "expenses.withdrawCompensation": key => change(key, (now, stored) =>
      withCompensation(stored, withdrawCompensation(now.compensation))),
    "expenses.settleCompensation": ({ on, invoice, receipt, ...key }) => change(key, (now, stored) => {
      if (receipt) requireOperation(receipt, "credit");
      return withCompensation(stored, settleCompensation(now.compensation, { on, invoice, receipt }));
    }),
    "expenses.revertCompensation": key => change(key, (now, stored) =>
      withCompensation(stored, revertCompensation(now.compensation))),
    "expenses.linkSpent": ({ spent, ...key }) => change(key, (_, stored) => {
      if (spent) requireOperation(spent, "debit");
      return { compensation: stored.compensation, ...spent ? { spent } : {} };
    }),
    "expenses.update": ({ expense: value, ...key }) => registryTransaction(db, () => {
      const before = current(key);
      if (value.id !== key.expenseId) refuse("invalid", "Идентификатор траты не меняется.");
      if (before.locked) refuse("conflict", lockedMessage);
      if (value.projectId === key.projectId) {
        expenses.save(value);
      } else {
        if (value.projectId !== generalExpenseProject && !record.get("project", value.projectId)) {
          refuse("not_found", "Проект не найден в реестре.");
        }
        if (expenses.find(value.projectId, value.id)) refuse("conflict", "В выбранном месте уже есть трата с таким идентификатором.");
        moveExpense(db, key.projectId, value);
      }
      return current({ projectId: value.projectId, expenseId: value.id });
    }),
  }, { experimental_discoverable: false });

  return {
    /** A confirmed calculation holds the expense: its fields and project stay as they are. */
    locked: (key: Key) => marks.claim(key) !== null,
    marks,
  };
}
