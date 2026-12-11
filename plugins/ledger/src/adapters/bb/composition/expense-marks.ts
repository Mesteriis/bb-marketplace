import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { billingChoice, key as billingKey } from "../../../core/billing/contracts.ts";
import {
  CompensationError, closeCandidates, compensationTotals, requestCompensation, revertCompensation, settleCompensation, withdrawCompensation,
  wayMissingMessage, type BankLink, type InvoiceLink,
} from "../../../core/expenses/compensation.ts";
import { compensationNote, separateWarning } from "../../../core/expenses/compensation-way.ts";
import { duplicateExpenseMessage, generalExpenseProject, type Expense, type Original } from "../../../core/expenses/contracts.ts";
import { expenseMarkSchemas, type ExpenseLedgerRow } from "../../../core/expenses/marks-contract.ts";
import { compensationWayContext, type CompensationWayContext } from "../expenses/compensation-way.ts";
import { openExpenseMarks, type StoredMarks } from "../expenses/marks.ts";
import { moveExpense } from "../expenses/move.ts";
import { expensePlaceExists, missingPlaceMessage } from "../expenses/place.ts";
import type { openExpenseStore } from "../expenses/store.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { compensationTaxDay } from "../../../core/periods/gate.ts";
import { noteExpenseEdit, noteGate } from "../periods/dry.ts";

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

  function row(value: Expense, originals: readonly Original[], read = marks.reader(), way: CompensationWayContext = compensationWayContext(db, true)): ExpenseLedgerRow {
    const { stored, compensation, locked } = read.view({ projectId: value.projectId, expenseId: value.id });
    const settled = compensation.state === "settled" ? compensation : null;
    return { expense: value, originals: [...originals], spent: stored.spent ?? null, compensation, locked,
      compensationNote: compensationNote(compensation, value, settled?.invoice ? way.numberOf(settled.clientId, settled.invoice) : null),
      compensationWarning: settled ? separateWarning(compensation, way.paymentsOf(settled.clientId)) : null };
  }

  /** «В составе счёта»: an invoice of the expense's client, as the catalog has it (Ledger's or the archive's). */
  function requireInvoice(clientId: string, link: InvoiceLink, on: string) {
    const way = compensationWayContext(db);
    if (!way.invoicesOf(clientId).some(row => row.contractId === link.contractId && row.month === link.month)) {
      refuse("not_found", "Счёт клиенту за этот месяц не найден: выберите счёт договора этого клиента.");
    }
    // Review of small slice 19: an invoice issued after the day of the reimbursement cannot hold it.
    const issuedOn = way.issuedOn(clientId, link);
    if (issuedOn && issuedOn > on) {
      const day = (value: string) => value.split("-").reverse().join(".");
      refuse("conflict", `Счёт № ${way.numberOf(clientId, link)} за ${link.month.slice(5, 7)}.${link.month.slice(0, 4)} выставлен ${day(issuedOn)}`
        + ` — позже дня возмещения ${day(on)}: выберите счёт, выставленный до этого дня.`);
    }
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
      // K3c-1, dry mode: a mark that changes the IRPF of a day leaves a line «отказал бы» for a closed one — the day it
      // touched and the day it touches; a mark without a tax footprint (due, in an invoice, the spent debit) leaves none.
      const after = current(key);
      const [was, now] = [compensationTaxDay(before.compensation, before.expense.date), compensationTaxDay(after.compensation, after.expense.date)];
      if (was !== now) noteGate(db, "expense.marks", `expense:${key.projectId}:${key.expenseId}`, [was, now]);
      return after;
    });
  }

  function ledger() {
    const originals = expenses.allOriginals();
    const read = marks.reader();
    const way = compensationWayContext(db, true);
    return expenses.all().map(value => row(value, originals.filter(item =>
      item.projectId === value.projectId && item.expenseId === value.id), read, way));
  }

  /** What the month close of a contract offers: its client's expenses «к компенсации» dated up to the month's end. */
  function candidates(contractId: string, month: string, rows: readonly ExpenseLedgerRow[]) {
    const client = db.prepare("SELECT json_extract(body, '$.clientId') AS client FROM ledger_registry_records WHERE kind='contract' AND id=?")
      .get(contractId)?.client;
    if (typeof client !== "string") return [];
    return closeCandidates(rows.map(item => ({ ...item, id: item.expense.id, date: item.expense.date })), client, month);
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

  /** The form's client: marks, changes or withdraws «к компенсации»; a reimbursed expense keeps its client. */
  function applyClient(key: Key, clientId: string | null | undefined) {
    if (clientId === undefined) return;
    const now = current(key).compensation;
    const owner = now.state === "none" ? null : now.clientId;
    if (owner === clientId) return;
    if (now.state === "invoiced" || now.state === "settled") {
      refuse("conflict", clientId === null ? "Компенсированную трату нельзя снять с компенсации."
        : "Компенсированную трату нельзя передать другому клиенту.");
    }
    const stored = marks.stored(key);
    if (clientId === null) {
      marks.save(key, withCompensation(stored, { state: "none" }));
      return;
    }
    if (!record.get("client", clientId)) refuse("not_found", "Клиент не найден в реестре.");
    marks.save(key, withCompensation(stored, { state: "due", clientId }));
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
    "expenses.settleCompensation": ({ way, on, invoice, receipt, ...key }) => {
      // Small slice 19: no way, no mark — never «вне счёта» by default.
      if (!way) refuse("invalid", wayMissingMessage);
      return change(key, (now, stored) => {
        if (receipt) requireOperation(receipt, "credit");
        if (way === "invoice" && invoice && now.compensation.state !== "none") requireInvoice(now.compensation.clientId, invoice, on);
        return withCompensation(stored, settleCompensation(now.compensation, { way, on, invoice, receipt }));
      });
    },
    "expenses.compensationChoices": key => {
      const { compensation: now, expense: value } = current(key);
      const receipts = db.prepare(`SELECT account, id, date, minor, currency, description FROM ledger_bank_operations
          WHERE currency=? AND date>=? AND CAST(minor AS INTEGER) > 0 ORDER BY date DESC, account, id LIMIT 200`).all(value.currency, value.date)
        .map(row => ({ account: String(row.account), operationId: String(row.id), date: String(row.date), minor: String(row.minor),
          currency: String(row.currency), description: String(row.description) }));
      return { invoices: now.state === "none" ? [] : compensationWayContext(db).invoicesOf(now.clientId), receipts };
    },
    "expenses.revertCompensation": key => change(key, (now, stored) =>
      withCompensation(stored, revertCompensation(now.compensation))),
    "expenses.linkSpent": ({ spent, ...key }) => change(key, (_, stored) => {
      if (spent) requireOperation(spent, "debit");
      return { compensation: stored.compensation, ...spent ? { spent } : {} };
    }),
    "expenses.create": ({ expense: value, clientId }) => registryTransaction(db, () => {
      if (!expensePlaceExists(db, value.projectId)) refuse("not_found", missingPlaceMessage);
      // Its own project first: a repeat there is «уже существует», whatever twin another project holds.
      if (!expenses.find(value.projectId, value.id) && expenses.elsewhere(value.projectId, value.id)) refuse("conflict", duplicateExpenseMessage(value.id));
      if (!expenses.create(value)) refuse("conflict", "Расход с таким идентификатором уже существует.");
      noteGate(db, "expense.create", `expense:${value.projectId}:${value.id}`, [value.date]);
      const key = { projectId: value.projectId, expenseId: value.id };
      applyClient(key, clientId);
      return current(key);
    }),
    "expenses.update": ({ expense: value, clientId, ...key }) => registryTransaction(db, () => {
      const before = current(key);
      if (value.id !== key.expenseId) refuse("invalid", "Идентификатор траты не меняется.");
      if (before.locked) refuse("conflict", lockedMessage);
      // K3c-1, dry mode: the day it had and the day it gets — when the edit changes the expense (a repeat changes nothing).
      const was = expenses.find(key.projectId, key.expenseId);
      if (JSON.stringify(was) !== JSON.stringify({ ...was, ...value })) noteExpenseEdit(db, `expense:${key.projectId}:${key.expenseId}`, was?.date, value.date);
      if (value.projectId === key.projectId) {
        expenses.save(value);
      } else {
        if (!expensePlaceExists(db, value.projectId)) refuse("not_found", missingPlaceMessage);
        if (expenses.find(value.projectId, value.id)) refuse("conflict", "В выбранном месте уже есть трата с таким идентификатором.");
        if (marks.everCalculated(key)) refuse("conflict", "Трата входила в расчёт месяца, хотя бы в прежнюю версию: перенести её в другой проект нельзя, исправить поля можно.");
        // The marks read from an earlier receipt confirmation follow the old project's client: keep them as they read now.
        marks.save(key, marks.stored(key));
        moveExpense(db, key.projectId, value);
      }
      const moved = { projectId: value.projectId, expenseId: value.id };
      applyClient(moved, clientId);
      return current(moved);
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
      const offered = candidates(contractId, month, rows).filter(item =>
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
    /** The close's compensation in EUR: what the latest version of this contract's month includes, nothing on offer. */
    summary(month: string, contractId: string) {
      return {
        compensationEurMinor: held(contractId, month).reduce((sum, entry) => sum + BigInt(entry.eurMinor), 0n).toString(),
        compensationNeedsConversion: false,
      };
    },
    /** A confirmed calculation holds the expense: its fields and project stay as they are. */
    locked: (key: Key) => marks.claim(key) !== null,
    marks,
  };
}
