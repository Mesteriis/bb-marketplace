import { useEffect, useRef, useState } from "react";
import { personalRpcSchemas } from "../../../core/personal/contract.ts";
import { expenseLedgerRow, expenseMarkSchemas } from "../../../core/expenses/marks-contract.ts";
import { generalExpenseProject } from "../../../core/expenses/contracts.ts";
import type { OperationFilter, PersonalOperation } from "../../../core/personal/contract.ts";
import { PersonalScreen, type PersonalScreenProps } from "../../../ui/personal/index.tsx";
import { Notice } from "../../../ui/kit/notice.tsx";
import { LedgerClientError } from "../client/index.ts";
import { defaultMonth } from "./context-bar.tsx";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

const today = () => new Date().toISOString().slice(0, 10);

/** The server's own text for a refused change (a conflict or an invalid label), the client's general text otherwise. */
async function explained<T>(request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    if (error instanceof LedgerClientError && error.reason) throw new Error(error.reason);
    throw error;
  }
}

/** An expense id that follows from the operation, so creating it twice finds the first one. */
async function expenseId(operation: PersonalOperation) {
  const bytes = new TextEncoder().encode(JSON.stringify([operation.account, operation.id]));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `bank-${[...digest].map(byte => byte.toString(16).padStart(2, "0")).join("").slice(0, 24)}`;
}

/** «Личные финансы»: the personal.* RPC behind the screen; expenses need the owner's expenses right as well. */
export function ConnectedPersonal({ call, session, context }: LedgerScreenProps) {
  if (!session.scopes.includes("archive")) return <Notice tone="warning">Личные финансы доступны с правом на архив.</Notice>;
  // The totals follow the month of the context bar above every section.
  return <PersonalData call={call} canExpenses={session.scopes.includes("expenses")} month={context.period?.id ?? defaultMonth()}
    initial={context.personalFilter} />;
}

function PersonalData({ call, canExpenses, month, initial }: Pick<LedgerScreenProps, "call"> & { canExpenses: boolean; month: string;
  initial?: LedgerScreenProps["context"]["personalFilter"] }) {
  // «Операции» from «Бюджет» open on the category of that month and region.
  const [filter, setFilterState] = useState<OperationFilter>(() => initial ? initial : {});
  const schemas = personalRpcSchemas;
  const { data: operations, refresh: refreshOperations } = useFinanceData(async () =>
    schemas["personal.operations"].output.parse(await call("personal.operations", filter)));
  const { data: categories, refresh: refreshCategories } = useFinanceData(async () =>
    schemas["personal.categories"].output.parse(await call("personal.categories", {})).categories);
  const { data: rules, refresh: refreshRules } = useFinanceData(async () =>
    schemas["personal.rules"].output.parse(await call("personal.rules", {})));
  const { data: summary, refresh: refreshSummary } = useFinanceData(async () =>
    schemas["personal.summary"].output.parse(await call("personal.summary", { month })));
  // The loaders read the filter and month of their render: a change reloads after it renders, not on the first mount.
  const mounted = useRef({ filter, month });
  useEffect(() => {
    if (mounted.current.filter !== filter) void refreshOperations();
    if (mounted.current.month !== month) void refreshSummary();
    mounted.current = { filter, month };
  }, [filter, month]);
  const changed = async () => { await Promise.all([refreshOperations(), refreshSummary()]); };

  const props: PersonalScreenProps = {
    today: today(), filter, month, operations, categories, rules, summary,
    setFilter: setFilterState,
    async label(keys, change) {
      const result = schemas["personal.label"].output.parse(await explained(call("personal.label", { operations: keys, ...change })));
      await changed();
      return result.changed;
    },
    async createRule(body) {
      await explained(call("personal.createRule", { ...body, id: crypto.randomUUID() }));
      await refreshRules();
    },
    async updateRule(id, body) {
      await explained(call("personal.updateRule", { ...body, id }));
      await Promise.all([refreshRules(), changed()]);
    },
    async reorderRules(order) {
      await explained(call("personal.reorderRules", { order }));
      await refreshRules();
    },
    async deleteRule(id) {
      await explained(call("personal.deleteRule", { id }));
      await Promise.all([refreshRules(), changed()]);
    },
    async ruleImpact(id, body) {
      return schemas["personal.ruleImpact"].output.parse(await explained(call("personal.ruleImpact",
        body ? { ...body, id } : { id, delete: true }))).count;
    },
    async previewRule(id) {
      return schemas["personal.previewRule"].output.parse(await explained(call("personal.previewRule", { id })));
    },
    async applyRule(id, token) {
      const result = schemas["personal.applyRule"].output.parse(await explained(call("personal.applyRule", { id, confirmation: token })));
      await changed();
      return result.changed;
    },
    async createCategory(name, type) {
      await explained(call("personal.createCategory", { id: crypto.randomUUID(), name, type }));
      await refreshCategories();
    },
    async renameCategory(id, name) {
      await explained(call("personal.renameCategory", { id, name }));
      await refreshCategories();
    },
    async hideCategory(id, hidden) {
      await explained(call("personal.hideCategory", { id, hidden }));
      await refreshCategories();
    },
    ...(canExpenses ? { expenses: {
      async create(operation, draft) {
        const id = await expenseId(operation);
        const expense = { projectId: generalExpenseProject, id, supplier: draft.supplier.trim(), category: draft.kind,
          date: operation.date, minor: operation.minor.replace(/^-/u, ""), currency: operation.currency, basis: draft.basis.trim() };
        try {
          await call("expenses.create", { expense, clientId: null });
        } catch (error) {
          // A repeat after a lost answer: the expense of this operation already exists, only the link is left.
          if (!(error instanceof LedgerClientError && error.code === "conflict")) throw error;
        }
        await explained(call("expenses.linkSpent", { projectId: generalExpenseProject, expenseId: id,
          spent: { account: operation.account, operationId: operation.id } }));
        await refreshOperations();
      },
      async choices(operation) {
        const year = Number(operation.date.slice(0, 4));
        const ledger = expenseMarkSchemas["expenses.compensationLedger"].output.parse(
          await call("expenses.compensationLedger", { year }));
        return ledger.rows.filter(row => !row.spent && row.expense.currency === operation.currency)
          .map(row => ({ projectId: row.expense.projectId, expenseId: row.expense.id, supplier: row.expense.supplier,
            date: row.expense.date, minor: row.expense.minor, currency: row.expense.currency }));
      },
      async link(operation, choice) {
        expenseLedgerRow.parse(await explained(call("expenses.linkSpent", { projectId: choice.projectId, expenseId: choice.expenseId,
          spent: { account: operation.account, operationId: operation.id } })));
        await refreshOperations();
      },
    } } : {}),
  };
  return <PersonalScreen {...props} />;
}
