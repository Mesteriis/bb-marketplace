import { createElement as h, useCallback, useEffect, useRef, useState } from "react";
import { expense, type Expense, type Original } from "../../../core/expenses/contracts.ts";
import { expenseMarkSchemas, type CompensationTotal, type ExpenseLedgerRow } from "../../../core/expenses/marks-contract.ts";
import { Expenses, type ExpenseKey, type Rows } from "../../../ui/expense-reconciliation/index.ts";
import { LedgerClientError } from "../client/errors.ts";
import { createExpenseReads, downloadOriginal } from "./expenses.ts";
import type { OperationCall } from "./session.ts";

export type ExpenseLedgerProps = {
  call: OperationCall;
  active: () => void;
  month: string;
  today: string;
  projects: readonly { id: string; name: string }[];
  generalAllowed: boolean;
  clients: readonly { id: string; name: string }[];
  defaultClientId?: string;
  initialTab?: string;
  initialDueOnly?: boolean;
  showMonth?: (month: string, notice: string) => void;
};

/** Reads every expense with its marks once, and again after each change the owner makes. */
export function ExpenseLedger(props: ExpenseLedgerProps) {
  const { call, month, active } = props;
  const year = Number(month.slice(0, 4));
  const [state, setState] = useState<{ ledger: Rows<ExpenseLedgerRow>; totals: readonly CompensationTotal[] }>({ ledger: { status: "loading" }, totals: [] });
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const value = expenseMarkSchemas["expenses.compensationLedger"].output.parse(
        await call("expenses", "expenses.compensationLedger", { year }));
      if (sequence.current === current) setState({ ledger: { status: "ready", rows: value.rows }, totals: value.totals });
      return value;
    } catch (error) {
      if (sequence.current === current) setState({ ledger: { status: "error", message: "Не удалось загрузить расходы Ledger." }, totals: [] });
      throw error;
    }
  }, [call, year]);
  useEffect(() => {
    void refresh().catch(() => undefined);
    return () => { sequence.current++; };
  }, [refresh]);

  const rpc = async (method: keyof typeof expenseMarkSchemas, input: object) => {
    expenseMarkSchemas[method].output.parse(await call("expenses", method, input));
  };
  const current = (key: ExpenseKey) => state.ledger.status === "ready"
    ? state.ledger.rows.find(row => row.expense.projectId === key.projectId && row.expense.id === key.expenseId) : undefined;
  /** Brings the compensation client in line with the form: mark, change or withdraw. */
  async function syncClient(key: ExpenseKey, clientId: string | null, before?: ExpenseLedgerRow["compensation"]) {
    const state = before?.state ?? "none";
    const now = state === "none" ? null : before && "clientId" in before ? before.clientId : null;
    if (clientId === now) return;
    if (clientId && (state === "none" || state === "due")) await rpc("expenses.requestCompensation", { ...key, clientId });
    else if (!clientId && state === "due") await rpc("expenses.withdrawCompensation", key);
  }
  async function after<T>(work: () => Promise<T>) {
    try {
      return await work();
    } finally {
      await refresh().catch(() => undefined);
    }
  }

  return h(Expenses, {
    month, today: props.today, ledger: state.ledger, totals: state.totals, projects: props.projects, clients: props.clients,
    generalAllowed: props.generalAllowed, initialTab: props.initialTab, initialDueOnly: props.initialDueOnly,
    defaultClientId: props.defaultClientId, showMonth: props.showMonth,
    newExpenseId: () => crypto.randomUUID(),
    openOriginal: (selected: Original) => downloadOriginal(createExpenseReads(call, selected.projectId), selected, active),
    createExpense: (value: Expense, clientId: string | null) => after(async () => {
      expense.parse(await call("expenses", "expense_save", value));
      await syncClient({ projectId: value.projectId, expenseId: value.id }, clientId);
    }),
    updateExpense: (key: ExpenseKey, value: Expense, clientId: string | null) => after(async () => {
      const before = current(key)?.compensation;
      await rpc("expenses.update", { ...key, expense: value });
      await syncClient({ projectId: value.projectId, expenseId: value.id }, clientId, before);
    }),
    requestCompensation: (key: ExpenseKey, clientId: string) => after(() => rpc("expenses.requestCompensation", { ...key, clientId })),
    settleCompensation: (key: ExpenseKey, on: string) => after(() => rpc("expenses.settleCompensation", { ...key, on })),
    revertCompensation: (key: ExpenseKey) => after(async () => {
      if (!current(key)) throw new LedgerClientError("invalid_response");
      await rpc("expenses.revertCompensation", key);
    }),
  });
}
