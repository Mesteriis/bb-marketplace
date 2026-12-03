import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { billingChoice, key as billingKey } from "../../../core/billing/contracts.ts";
import {
  CompensationError, closeCandidates, compensationTotals, requestCompensation, revertCompensation, settleCompensation, withdrawCompensation,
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

  function ledger() {
    const originals = expenses.allOriginals();
    return expenses.all().map(value => row(value, originals.filter(item =>
      item.projectId === value.projectId && item.expenseId === value.id)));
  }

  /** What the month close of a contract offers: its client's expenses «к компенсации» dated up to the month's end. */
  function candidates(contractId: string, month: string) {
    const client = db.prepare("SELECT json_extract(body, '$.clientId') AS client FROM ledger_registry_records WHERE kind='contract' AND id=?")
      .get(contractId)?.client;
    if (typeof client !== "string") return [];
    return closeCandidates(ledger().map(item => ({ ...item, id: item.expense.id, date: item.expense.date })), client, month);
  }

  /** The compensations the latest version of a contract's month holds, as the owner chose them then. */
  function held(contractId: string, month: string) {
    if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_billing_versions'").get()) return [];
    const row = db.prepare("SELECT body FROM ledger_billing_versions WHERE contract_id=? AND month=? ORDER BY version DESC LIMIT 1")
      .get(contractId, month);
    if (!row) return [];
    const body = JSON.parse(String(row.body)) as { calculation: { compensations: {
      projectId: string; expenseId: string; eurMinor: string; basis: string; originals: { id: string }[];
    }[] } };
    return body.calculation.compensations;
  }

  const withCompensation = (stored: StoredMarks, compensation: StoredMarks["compensation"]) =>
    ({ ...stored.spent ? { spent: stored.spent } : {}, compensation });

  bb.rpc.register(defineRpcContract(expenseMarkSchemas), {
    "expenses.compensationLedger"({ year }) {
      const rows = ledger();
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
        if (marks.everCalculated(key)) refuse("conflict", "Трата входила в расчёт месяца: её нельзя перенести в другой проект.");
        // The marks read from an earlier receipt confirmation follow the old project's client: keep them as they read now.
        marks.save(key, marks.stored(key));
        moveExpense(db, key.projectId, value);
      }
      return current({ projectId: value.projectId, expenseId: value.id });
    }),
  }, { experimental_discoverable: false });

  bb.rpc.register(defineRpcContract({
    "expenses.billingChoices": { input: billingKey, output: z.array(billingChoice) },
  }), {
    "expenses.billingChoices"({ contractId, month }) {
      // A new version of the month starts from the one before: what it holds is offered again, already ticked.
      const kept = held(contractId, month);
      const rows = ledger();
      const keptRows = kept.flatMap(entry => {
        const item = rows.find(other => other.expense.projectId === entry.projectId && other.expense.id === entry.expenseId);
        return item ? [{ item, entry }] : [];
      });
      const offered = candidates(contractId, month).filter(item =>
        !kept.some(entry => entry.projectId === item.expense.projectId && entry.expenseId === item.expense.id));
      return [...keptRows.map(({ item, entry }) => ({ item, entry })), ...offered.map(item => ({ item, entry: undefined }))]
        .sort((a, b) => a.item.expense.date.localeCompare(b.item.expense.date) || a.item.expense.id.localeCompare(b.item.expense.id))
        .map(({ item: { expense: value, originals }, entry }) => ({
          projectId: value.projectId, expenseId: value.id, supplier: value.supplier, date: value.date,
          currency: value.currency, minor: value.minor,
          originalIds: entry ? entry.originals.map(original => original.id) : originals.slice(0, 20).map(original => original.id),
          included: !!entry, ...entry ? { eurMinor: entry.eurMinor, basis: entry.basis } : {},
        }));
    },
  }, { experimental_discoverable: false });

  return {
    /** The client's name and what it still has to reimburse (marked and invoiced, unpaid), per currency. */
    due(clientId: string) {
      const name = db.prepare("SELECT json_extract(body, '$.name') AS name FROM ledger_registry_records WHERE kind='client' AND id=?")
        .get(clientId)?.name;
      const totals = compensationTotals(ledger().map(item => ({ ...item.expense, compensation: item.compensation })), 0);
      return { client: typeof name === "string" ? name : clientId,
        due: totals.filter(row => row.clientId === clientId && row.dueMinor !== "0")
          .map(row => ({ currency: row.currency, minor: row.dueMinor })) };
    },
    /**
     * The close's compensation in EUR: the expenses on offer and those this calculation already holds; other
     * currencies need the owner's conversion.
     */
    summary(month: string, contractId: string) {
      const held = ledger().filter(item => item.compensation.state === "invoiced"
        && item.compensation.invoice.contractId === contractId && item.compensation.invoice.month === month);
      const values = [...candidates(contractId, month), ...held].map(item => item.expense);
      return {
        compensationEurMinor: values.reduce((sum, value) => value.currency === "EUR" ? sum + BigInt(value.minor) : sum, 0n).toString(),
        compensationNeedsConversion: values.some(value => value.currency !== "EUR"),
      };
    },
    /** A confirmed calculation holds the expense: its fields and project stay as they are. */
    locked: (key: Key) => marks.claim(key) !== null,
    marks,
  };
}
