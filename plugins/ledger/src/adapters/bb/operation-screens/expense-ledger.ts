import { createElement as h, useCallback, useEffect, useRef, useState } from "react";
import type { Expense, Original } from "../../../core/expenses/contracts.ts";
import { expenseMarkSchemas, type CompensationTotal, type ExpenseLedgerRow } from "../../../core/expenses/marks-contract.ts";
import { Expenses, type ExpenseKey, type Rows } from "../../../ui/expense-reconciliation/index.ts";
import type { SettleInput } from "../../../ui/expense-reconciliation/settle-form.tsx";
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
  clientNames?: readonly { id: string; name: string }[];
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
  async function after<T>(work: () => Promise<T>) {
    try {
      return await work();
    } finally {
      await refresh().catch(() => undefined);
    }
  }

  return h(Expenses, {
    month, today: props.today, ledger: state.ledger, totals: state.totals, projects: props.projects, clients: props.clients,
    clientNames: props.clientNames,
    generalAllowed: props.generalAllowed, initialTab: props.initialTab, initialDueOnly: props.initialDueOnly,
    defaultClientId: props.defaultClientId, showMonth: props.showMonth,
    newExpenseId: () => crypto.randomUUID(),
    openOriginal: (selected: Original) => downloadOriginal(createExpenseReads(call, selected.projectId), selected, active),
    // The expense and its compensation client change in one server transaction.
    createExpense: (value: Expense, clientId: string | null) => after(() => rpc("expenses.create", { expense: value, clientId })),
    updateExpense: (key: ExpenseKey, value: Expense, clientId: string | null | undefined) =>
      after(() => rpc("expenses.update", { ...key, expense: value, ...clientId === undefined ? {} : { clientId } })),
    requestCompensation: (key: ExpenseKey, clientId: string) => after(() => rpc("expenses.requestCompensation", { ...key, clientId })),
    settleCompensation: (key: ExpenseKey, input: SettleInput) => after(() => rpc("expenses.settleCompensation", { ...key, ...input })),
    compensationChoices: async (key: ExpenseKey) =>
      expenseMarkSchemas["expenses.compensationChoices"].output.parse(await call("expenses", "expenses.compensationChoices", key)),
    revertCompensation: (key: ExpenseKey) => after(async () => {
      if (!current(key)) throw new LedgerClientError("invalid_response");
      await rpc("expenses.revertCompensation", key);
    }),
  });
}
