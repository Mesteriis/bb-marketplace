import { currencyPlaces } from "../../../core/money.ts";
import "../../../ui/overview-import/overview-import.css";
import type { AccountingSelection } from "../reconciliation/accounting.ts";
import { createElement as h, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { OverviewScreen, MacTowerImportScreen, ImportJournalScreen } from "../../../ui/overview-import/index.ts";
import type { ImportJournalEntry, ImportSource, OverviewData, OverviewProps, ScreenState } from "../../../ui/overview-import/index.ts";
import { BankReconciliation, Documents, Expenses } from "../../../ui/expense-reconciliation/index.ts";
import type { Compensation, Rows } from "../../../ui/expense-reconciliation/index.ts";
import { money } from "../../../ui/expense-reconciliation/controls.ts";
import { billingSchemas, type BillingKey } from "../../../core/billing/contracts.ts";
import { expense, generalExpenseProject, original, type Original } from "../../../core/expenses/contracts.ts";
import type { BankOperation } from "../../../core/reconciliation/csv.ts";
import type { InvoiceKey } from "../../../core/reconciliation/payment.ts";
import type { LedgerSession } from "../client/index.ts";
import { LedgerClientError } from "../client/errors.ts";
import { createBankActions, loadInvoiceChoices } from "./bank.ts";
import { createExpenseReads, downloadOriginal } from "./expenses.ts";
import { createImportActions } from "./migration.ts";
import { createOperationCall, type OperationCall, type OperationTransport } from "./session.ts";
import { monthTitle } from "../../../ui/kit/dates.ts";

type Client = OperationTransport & { subscribe: (listener: () => void) => () => void };
type WorkspaceSummary = { tasks: OverviewData["tasks"]; history: OverviewData["history"] };
type Navigation = Pick<OverviewProps, "openClose" | "openTask" | "openHistory">;

export type LedgerOperationScreenProps = {
  client: Client;
  screen: "overview" | "mactower" | "import-journal" | "expenses" | "documents" | "bank";
  /** Catalogs contain only contexts selected by the shell for this owner session. */
  projectIds?: readonly string[];
  projectId?: string;
  generalExpenses?: boolean;
  /** The context bar's month: the expenses table shows it. */
  month?: string;
  bankAccounts?: readonly string[];
  bankContext?: AccountingSelection;
  invoiceKeys?: readonly InvoiceKey[];
  period?: BillingKey;
  navigation?: Navigation;
  summary?: WorkspaceSummary;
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
  const key = JSON.stringify([id, screen, props.generalExpenses, props.month, projectId, projectIds, bankAccounts, bankContext, invoiceKeys, period]);
  return h(OperationSession, { ...props, session, key });
}

function unavailable(screen: LedgerOperationScreenProps["screen"]) {
  const state = { status: "forbidden" } as const;
  if (screen === "overview") return h(OverviewScreen, { state });
  if (screen === "import-journal") return h(ImportJournalScreen, { state });
  return h("p", { role: "alert" }, "Недостаточно прав для выбранного раздела Ledger.");
}

function OperationSession({ client, session, screen, projectId, projectIds = empty, generalExpenses, month, period, navigation, summary,
  bankAccounts = empty, bankContext, invoiceKeys = empty }: LedgerOperationScreenProps & { session: LedgerSession }) {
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
    case "overview":
      return h(Overview, { call, period, navigation, summary, billing: session.scopes.includes("time"), archive: session.scopes.includes("archive") });
    case "mactower":
    case "import-journal":
      return session.scopes.includes("archive") ? h(Migration, { call, screen }) : unavailable(screen);
    case "expenses":
    case "documents": {
      if (generalExpenses && session.scopes.includes("expenses")) {
        return h(ExpenseProject, { call, projectId: generalExpenseProject, active, screen, month });
      }
      const selected = projectId ?? (projectIds.length === 1 ? projectIds[0] : undefined);
      return session.scopes.includes("expenses") && selected && projectIds.includes(selected)
        ? h(ExpenseProject, { call, projectId: selected, active, screen, month }) : unavailable(screen);
    }
    case "bank":
      return session.scopes.includes("archive") && bankAccounts.length
        ? h(Bank, { call, accounts: bankAccounts, keys: invoiceKeys, context: bankContext }) : unavailable(screen);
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

function formatHours(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const remainder = seconds % 60;
  return [`${hours} ч`, minutes ? `${minutes} мин` : "", remainder ? `${remainder} с` : ""].filter(Boolean).join(" ");
}

function Overview({ call, period, navigation, summary, billing, archive }: {
  call: OperationCall; period?: BillingKey; navigation?: Navigation; summary?: WorkspaceSummary; billing: boolean; archive: boolean;
}) {
  const load = useCallback(async (): Promise<OverviewData> => {
    const [closed, journal] = await Promise.all([
      billing && period ? call("time", "billing.latest", period).then(value => billingSchemas["billing.latest"].output.parse(value)) : null,
      archive && !summary ? call<ImportJournalEntry[]>("archive", "import.journal") : [],
    ]);
    const estimate = !closed && billing && period && summary
      ? await call("time", "billing.overview", period)
        .then(value => billingSchemas["billing.overview"].output.parse(value))
        .catch(error => {
          if (error instanceof LedgerClientError && (error.code === "forbidden" || error.code === "session_ended")) throw error;
          return null;
        })
      : null;
    const calculation = closed?.calculation;
    const seconds = calculation?.lines.reduce((sum, line) =>
      line.rates.reduce((lineSum, item) => lineSum + item.seconds, sum), 0) ?? estimate?.seconds;
    const direct = calculation?.kind === "calculated_direct" ? calculation : null;
    const services = direct?.servicesMinor
      ?? (calculation?.kind === "calculated" ? calculation.servicesRubMinor : estimate?.services?.minor ?? estimate?.servicesRubMinor);
    const servicesCurrency = direct?.currency ?? estimate?.services?.currency ?? "RUB";
    const compensationCurrency = direct?.currency ?? "EUR";
    const compensation = direct?.compensationMinor
      ?? (calculation?.kind === "calculated" ? calculation.compensationEurMinor : estimate?.compensationEurMinor);
    const metrics = billing && period ? [
      { label: "Часы", value: seconds === undefined ? "Недоступно" : formatHours(seconds) },
      { label: "Начисления", value: services == null ? "Недоступно" : money(services, servicesCurrency, currencyPlaces(servicesCurrency)),
        detail: closed ? "За закрытый месяц" : "По подтверждённым часам" },
      { label: "Компенсации", value: compensation == null ? "Недоступно" : money(compensation, compensationCurrency, currencyPlaces(compensationCurrency)),
        detail: estimate?.compensationNeedsConversion ? "Для чеков в другой валюте требуется пересчёт" : undefined },
    ] : [];
    const tasks = summary?.tasks ?? (billing && period ? [{
      id: "close-month", title: "Закрытие месяца", detail: closed ? `Версия ${closed.version}` : "Сверить и подтвердить расчёт",
      completed: closed !== null,
    }] : []);
    const history = summary?.history ?? journal.map(entry => ({
      id: entry.token, title: "Перенос MacTower", detail: entry.appliedAt.slice(0, 10), status: "Подтверждён",
    }));
    return {
      period: billing && period ? { label: monthTitle(period.month), status: closed ? "Месяц закрыт" : summary ? (tasks.some(task => !task.completed)
        ? `Осталось проверить: ${tasks.filter(task => !task.completed).length}` : "Все проверки пройдены") : "Месяц открыт" } : null,
      metrics, tasks, history,
    };
  }, [call, period?.contractId, period?.month, billing, archive, summary]);
  const [state] = useData(load);
  return h(OverviewScreen, {
    state: billing || archive ? state : { status: "forbidden" },
    showTitle: summary === undefined,
    openClose: billing && period ? navigation?.openClose : undefined,
    openTask: (summary || billing && period) ? navigation?.openTask : undefined,
    openHistory: archive ? navigation?.openHistory : undefined,
  });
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

function ExpenseProject({ call, projectId, screen, active, month }: {
  call: OperationCall; projectId: string; screen: "expenses" | "documents"; active: () => void; month?: string;
}) {
  const reads = useMemo(() => createExpenseReads(call, projectId), [call, projectId]);
  const [expenses, refreshExpenses] = useData(reads.expenses);
  const items = expenses.status === "ready" ? expenses.data : empty;
  const loadCompensations = useCallback(() => screen === "expenses" && projectId !== generalExpenseProject
    ? reads.compensations(items) : Promise.resolve([]), [reads, items, screen, projectId]);
  // The expenses table opens the originals of its month's expenses; the documents screen lists them all.
  const loadOriginals = useCallback(() => screen === "documents" ? reads.originals(items)
    : reads.originals(items.filter(row => !!month && row.date.startsWith(`${month}-`))), [reads, items, screen, month]);
  const [compensations, refreshCompensations] = useData(loadCompensations);
  const [originals, refreshOriginals] = useData(loadOriginals);

  if (screen === "documents") return h(Documents, {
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
  return h(Expenses, {
    projectId, month: month ?? new Date().toISOString().slice(0, 7), expenses: listState(expenses),
    originals: listState<Original>(expenses.status === "ready" ? originals : { status: expenses.status }),
    openOriginal: selected => {
      if (selected.projectId !== projectId) throw new LedgerClientError("forbidden");
      return downloadOriginal(reads, selected, active);
    },
    compensations: listState<Compensation>(expenses.status === "ready" ? compensations : { status: expenses.status }),
    newExpenseId: () => crypto.randomUUID(),
    saveExpense: async value => {
      if (value.projectId !== projectId) throw new LedgerClientError("forbidden");
      const saved = expense.parse(await reads.read("expense_save", value));
      const rows = await refreshExpenses();
      if (!rows.some(row => row.id === value.id && row.projectId === projectId)) throw new LedgerClientError("invalid_response");
      return saved;
    },
    confirmCompensation: async value => {
      if (value.projectId !== projectId || !items.some(row => row.id === value.expenseId)) throw new LedgerClientError("forbidden");
      await reads.read("expenses.confirmCompensation", value);
      const rows = await refreshCompensations();
      if (!rows.some(row => row.expenseId === value.expenseId && row.receiptId === value.receiptId
        && row.currency === value.currency && row.minor === value.minor && row.status === "confirmed")) {
        throw new LedgerClientError("invalid_response");
      }
    },
  });
}

function Bank({ call, accounts, keys, context }: {
  call: OperationCall; accounts: readonly string[]; keys: readonly InvoiceKey[]; context?: AccountingSelection;
}) {
  const [operations, setOperations] = useState<Rows<BankOperation>>({ status: "ready", rows: [] });
  const load = useCallback(() => loadInvoiceChoices(call, keys, context), [call, keys, context]);
  const [invoices] = useData(load);
  const actions = useMemo(() => createBankActions(call, accounts, keys, setOperations, context), [call, accounts, keys, context]);
  return h(BankReconciliation, { defaultAccount: context ? accounts[0] : undefined, invoices: listState(invoices), operations, ...actions });
}
