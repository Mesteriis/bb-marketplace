import "../../../ui/overview-import/overview-import.css";
import type { AccountingSelection } from "../reconciliation/accounting.ts";
import { createElement as h, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { MacTowerImportScreen, ImportJournalScreen } from "../../../ui/overview-import/index.ts";
import type { ImportJournalEntry, ImportSource, ScreenState } from "../../../ui/overview-import/index.ts";
import { BankReconciliation, Documents } from "../../../ui/expense-reconciliation/index.ts";
import type { Rows } from "../../../ui/expense-reconciliation/index.ts";
import { ExpenseLedger } from "./expense-ledger.ts";
import type { BillingKey } from "../../../core/billing/contracts.ts";
import { expense, generalExpenseProject, original, type Original } from "../../../core/expenses/contracts.ts";
import type { BankOperation } from "../../../core/reconciliation/csv.ts";
import type { InvoiceKey } from "../../../core/reconciliation/payment.ts";
import type { LedgerSession } from "../client/index.ts";
import { LedgerClientError } from "../client/errors.ts";
import { createBankActions, loadInvoiceChoices } from "./bank.ts";
import { createExpenseReads, downloadOriginal } from "./expenses.ts";
import { createImportActions } from "./migration.ts";
import { createOperationCall, type OperationCall, type OperationTransport } from "./session.ts";

type Client = OperationTransport & { subscribe: (listener: () => void) => () => void };

export type LedgerOperationScreenProps = {
  client: Client;
  screen: "mactower" | "import-journal" | "expenses" | "documents" | "bank";
  /** Catalogs contain only contexts selected by the shell for this owner session. */
  projectIds?: readonly string[];
  projectId?: string;
  generalExpenses?: boolean;
  /** The context bar's month: the expenses table shows it. */
  month?: string;
  /** Moves the context bar to a saved expense's month, with the notice to show there. */
  showMonth?: (month: string, notice: string) => void;
  bankAccounts?: readonly string[];
  bankContext?: AccountingSelection;
  invoiceKeys?: readonly InvoiceKey[];
  period?: BillingKey;
  /** The expenses screen: projects shown as tabs, clients who may reimburse, and how it opens. */
  ledger?: {
    projects: readonly { id: string; name: string }[];
    clients: readonly { id: string; name: string }[];
    /** Every client's name, for expenses marked to a client outside the context. */
    clientNames?: readonly { id: string; name: string }[];
    generalAllowed: boolean;
    defaultClientId?: string;
    initialTab?: string;
    initialDueOnly?: boolean;
    today: string;
  };
};

const sessionKeys = new WeakMap<LedgerSession, number>();
let sessionCount = 0;
const empty = [] as const;

export function LedgerOperationScreen(props: LedgerOperationScreenProps) {
  const { client, screen, projectId, projectIds, bankAccounts, bankContext, invoiceKeys, period } = props;
  const session = useSyncExternalStore(client.subscribe, client.getSession, () => null);
  if (!session) return unavailable(screen);
  let id = sessionKeys.get(session);
  if (id === undefined) {
    id = ++sessionCount;
    sessionKeys.set(session, id);
  }
  const key = JSON.stringify([id, screen, props.generalExpenses, props.month, projectId, projectIds, bankAccounts, bankContext, invoiceKeys, period,
    screen === "expenses" ? props.ledger : null]);
  return h(OperationSession, { ...props, session, key });
}

function unavailable(screen: LedgerOperationScreenProps["screen"]) {
  const state = { status: "forbidden" } as const;
  if (screen === "import-journal") return h(ImportJournalScreen, { state });
  return h("p", { role: "alert" }, "Недостаточно прав для выбранного раздела Ledger.");
}

function OperationSession({ client, session, screen, projectId, projectIds = empty, generalExpenses, month, showMonth,
  bankAccounts = empty, bankContext, invoiceKeys = empty, ledger }: LedgerOperationScreenProps & { session: LedgerSession }) {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const call = useMemo(() => createOperationCall(client, session, () => mounted.current), [client, session]);
  const active = () => {
    if (!mounted.current || client.getSession() !== session || session.expiresAt <= Date.now()) {
      throw new LedgerClientError("session_ended");
    }
  };

  switch (screen) {
    case "mactower":
    case "import-journal":
      return session.scopes.includes("archive") ? h(Migration, { call, screen }) : unavailable(screen);
    case "expenses":
      return session.scopes.includes("expenses") && ledger
        ? h(ExpenseLedger, { call, active, month: month ?? ledger.today.slice(0, 7), showMonth, ...ledger }) : unavailable(screen);
    case "documents": {
      if (generalExpenses && session.scopes.includes("expenses")) {
        return h(ExpenseProject, { call, projectId: generalExpenseProject, active });
      }
      const selected = projectId ?? (projectIds.length === 1 ? projectIds[0] : undefined);
      return session.scopes.includes("expenses") && selected && projectIds.includes(selected)
        ? h(ExpenseProject, { call, projectId: selected, active }) : unavailable(screen);
    }
    case "bank":
      return session.scopes.includes("archive") && bankAccounts.length
        ? h(Bank, { call, accounts: bankAccounts, keys: invoiceKeys, context: bankContext, month }) : unavailable(screen);
  }
}

function useData<T>(load: () => Promise<T>) {
  const [state, setState] = useState<ScreenState<T>>({ status: "loading" });
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const data = await load();
      if (sequence.current === current) setState({ status: "ready", data });
      return data;
    } catch (error) {
      if (sequence.current === current) {
        setState({ status: error instanceof LedgerClientError && error.code === "forbidden" ? "forbidden" : "error" });
      }
      throw error;
    }
  }, [load]);
  useEffect(() => {
    void refresh().catch(() => undefined);
    return () => { sequence.current++; };
  }, [refresh]);
  return [state, refresh] as const;
}

function listState<T>(state: ScreenState<T[]>): Rows<T> {
  if (state.status === "ready") return { status: "ready", rows: state.data };
  if (state.status === "loading") return { status: "loading" };
  return { status: "error", message: "Не удалось загрузить данные Ledger." };
}

function Migration({ call, screen }: { call: OperationCall; screen: "mactower" | "import-journal" }) {
  const loadJournal = useCallback(() => call<ImportJournalEntry[]>("archive", "import.journal"), [call]);
  const loadSource = useCallback(() => screen === "mactower"
    ? call<ImportSource | null>("archive", "import.source") : Promise.resolve(null), [call, screen]);
  const [journal, refreshJournal] = useData(loadJournal);
  const [source, refreshSource] = useData(loadSource);
  const current = source.status === "ready" ? source.data : null;
  const actions = useMemo(() => current && createImportActions(call, current, refreshJournal, refreshSource),
    [call, current, refreshJournal, refreshSource]);
  if (screen === "import-journal") return h(ImportJournalScreen, { state: journal });
  if (current && actions) return h(MacTowerImportScreen, { state: { status: "ready", data: current }, ...actions });
  // A non-ready state cannot invoke actions.
  return h(MacTowerImportScreen, {
    state: { status: source.status === "ready" ? "empty" : source.status },
    preview: unavailableImport, apply: unavailableImport,
  });
}

const unavailableImport = async () => ({ ok: false, code: "unavailable" } as const);

/** Incoming documents of one project or the general ledger: originals attach to its expenses. */
function ExpenseProject({ call, projectId, active }: { call: OperationCall; projectId: string; active: () => void }) {
  const reads = useMemo(() => createExpenseReads(call, projectId), [call, projectId]);
  const [expenses] = useData(reads.expenses);
  const items = expenses.status === "ready" ? expenses.data : empty;
  const loadOriginals = useCallback(() => reads.originals(items), [reads, items]);
  const [originals, refreshOriginals] = useData(loadOriginals);
  return h(Documents, {
    projectId, expenses: listState(expenses), originals: listState<Original>(expenses.status === "ready" ? originals : { status: expenses.status }),
    openOriginal: selected => {
      if (selected.projectId !== projectId) throw new LedgerClientError("forbidden");
      return downloadOriginal(reads, selected, active);
    },
    uploadOriginal: async value => {
      if (value.projectId !== projectId || !items.some(row => row.id === value.expenseId)) throw new LedgerClientError("forbidden");
      const saved = original.parse(await reads.read("expense_original_upload", value));
      const rows = await refreshOriginals();
      if (!rows.some(row => row.id === saved.id && row.expenseId === saved.expenseId)) throw new LedgerClientError("invalid_response");
      return saved;
    },
  });
}

function Bank({ call, accounts, keys, context, month }: {
  call: OperationCall; accounts: readonly string[]; keys: readonly InvoiceKey[]; context?: AccountingSelection; month?: string;
}) {
  const [operations, setOperations] = useState<Rows<BankOperation>>({ status: "ready", rows: [] });
  const load = useCallback(() => loadInvoiceChoices(call, keys, context), [call, keys, context]);
  const [invoices] = useData(load);
  const actions = useMemo(() => createBankActions(call, accounts, keys, setOperations, context), [call, accounts, keys, context]);
  return h(BankReconciliation, { accounts, month, invoices: listState(invoices), operations, ...actions });
}
