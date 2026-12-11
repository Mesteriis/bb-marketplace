import { useRef, useState, type ReactNode } from "react";
import { generalExpenseProject, type Expense, type Original } from "../../core/expenses/contracts.ts";
import type { CompensationTotal, ExpenseLedgerRow } from "../../core/expenses/marks-contract.ts";
import { Button } from "../kit/button.tsx";
import { DataTable, type TableRow } from "../kit/data-table.tsx";
import { monthTitle } from "../kit/dates.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";
import { Tabs } from "../kit/tabs.tsx";
import { dataValue, rows, useAction, type Rows } from "./controls.ts";
import { ExpenseForm } from "./expense-form.tsx";
import { compensationLines, expenseTotals, ledgerRows, savedMonth, type Client, type ExpenseRow } from "./expense-rows.ts";
import { SettleForm, type SettleChoices, type SettleInput } from "./settle-form.tsx";

export type ExpenseKey = { projectId: string; expenseId: string };

export interface ExpensesProps {
  /** The month of the context bar: the table shows its expenses unless «К компенсации» is on. */
  month: string;
  /** Today, the default day of «Компенсировано». */
  today: string;
  ledger: Rows<ExpenseLedgerRow>;
  /** Per client and currency, for the year of `month`. */
  totals: readonly CompensationTotal[];
  projects: readonly { id: string; name: string }[];
  generalAllowed: boolean;
  clients: readonly Client[];
  /** Names of every client: an expense may be marked to a client outside the context. */
  clientNames?: readonly Client[];
  /** The tab opened first: «all», the general ledger or a project. */
  initialTab?: string;
  /** Opens with the «К компенсации» filter on, e.g. from the overview. */
  initialDueOnly?: boolean;
  /** The client marked by «К компенсации» in one click; without it the row asks. */
  defaultClientId?: string;
  openOriginal?: (original: Original) => Promise<void>;
  newExpenseId: () => string;
  createExpense: (value: Expense, clientId: string | null) => Promise<void>;
  updateExpense: (key: ExpenseKey, value: Expense, clientId: string | null | undefined) => Promise<void>;
  requestCompensation: (key: ExpenseKey, clientId: string) => Promise<void>;
  /** «Компенсировано» in the way the owner names (small slice 19). */
  settleCompensation: (key: ExpenseKey, input: SettleInput) => Promise<void>;
  /** The client's invoices and the incoming operations the form offers. */
  compensationChoices: (key: ExpenseKey) => Promise<SettleChoices>;
  revertCompensation: (key: ExpenseKey) => Promise<void>;
  /** Moves the table to the month of an expense saved with another month's date, with the notice to show there. */
  showMonth?: (month: string, notice: string) => void;
}

const columns = [
  { key: "date", label: "Дата" }, { key: "supplier", label: "Поставщик" }, { key: "amount", label: "Сумма", align: "end" as const },
  { key: "spent", label: "Потрачено" }, { key: "invoice", label: "Инвойс" }, { key: "compensation", label: "Компенсация" },
  { key: "action", label: "Действия", align: "end" as const },
];

const keyOf = (row: ExpenseRow): ExpenseKey => ({ projectId: row.source.expense.projectId, expenseId: row.id });
const clientOf = (row: ExpenseRow) => row.source.compensation.state === "none" ? undefined : row.source.compensation.clientId;

/** «Расходы и компенсации»: every expense with its spent, invoice and compensation marks in one table. */
export function Expenses(props: ExpensesProps) {
  const { month, ledger, projects, clients } = props;
  const [tab, setTab] = useState(props.initialTab ?? "all");
  const [dueOnly, setDueOnly] = useState(!!props.initialDueOnly);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<{ id: string; kind: "request" | "settle" | "edit" }>();
  const action = useAction();
  const tabs = [
    { id: "all", label: "Все" },
    ...props.generalAllowed ? [{ id: generalExpenseProject, label: "Общие" }] : [],
    ...projects.map(project => ({ id: project.id, label: project.name })),
  ];
  // «Все» is the general ledger and the listed projects: another client's project stays out.
  const visible = rows(ledger).filter(row => tabs.some(item => item.id === row.expense.projectId));
  const names = props.clientNames ?? clients;
  const table = ledgerRows({ rows: visible, tab, dueOnly, month, clients: names });
  const totals = expenseTotals(table);
  const lines = compensationLines(props.totals.filter(row => clients.some(client => client.id === row.clientId)),
    names, Number(month.slice(0, 4)));
  const monthText = monthTitle(month);
  const place = tab === "all" ? (props.generalAllowed ? generalExpenseProject : projects[0]?.id ?? generalExpenseProject) : tab;
  const toggle = (id: string, kind: "request" | "settle" | "edit") =>
    setOpen(current => current?.id === id && current.kind === kind ? undefined : { id, kind });
  // One loader per expense while the screen lives: the form reads its choices once when it opens.
  const loaders = useRef(new Map<string, () => Promise<SettleChoices>>());
  const choices = (key: ExpenseKey) => {
    const id = JSON.stringify([key.projectId, key.expenseId]);
    let load = loaders.current.get(id);
    if (!load) {
      load = () => props.compensationChoices(key);
      loaders.current.set(id, load);
    }
    return load;
  };
  const run = (work: () => Promise<void>, done: string) => void action.run(async () => {
    await work();
    loaders.current.clear();
    setOpen(undefined);
    return done;
  });

  function actionsOf(row: ExpenseRow): ReactNode {
    const key = keyOf(row);
    // No actions, no cell: a narrow pane shows no empty «Действия» caption.
    if (!row.actions.length) return undefined;
    return <span className="ledger-expense-row-actions">{row.actions.map(kind => {
      switch (kind) {
        case "request": return <Button key={kind} rank="quiet" disabled={action.busy} aria-expanded={props.defaultClientId ? undefined : open?.id === row.id && open.kind === "request"}
          onClick={() => props.defaultClientId
            ? run(() => props.requestCompensation(key, props.defaultClientId!), "Трата отмечена к компенсации.")
            : toggle(row.id, "request")}>К компенсации</Button>;
        case "settle": return <Button key={kind} rank="quiet" disabled={action.busy} aria-expanded={open?.id === row.id && open.kind === "settle"}
          onClick={() => toggle(row.id, "settle")}>Компенсировано</Button>;
        case "revert": return <Button key={kind} rank="quiet" disabled={action.busy}
          onClick={() => run(() => props.revertCompensation(key), "Отметка возвращена.")}>Вернуть</Button>;
        case "edit": return <Button key={kind} rank="quiet" disabled={action.busy} aria-expanded={open?.id === row.id && open.kind === "edit"}
          onClick={() => toggle(row.id, "edit")}>Изменить</Button>;
      }
    })}</span>;
  }

  function detailOf(row: ExpenseRow): ReactNode {
    if (open?.id !== row.id) return undefined;
    const key = keyOf(row);
    if (open.kind === "edit") return <ExpenseForm initial={row.source.expense} initialClient={clientOf(row)} place={row.source.expense.projectId}
      projects={projects} generalAllowed={props.generalAllowed} clients={clients} clientNames={names} newExpenseId={props.newExpenseId}
      submit={async (value, clientId) => {
        await props.updateExpense(key, value, clientId);
        setOpen(undefined);
        // The form closes with the row: the screen says what happened.
        const text = moved(value.date) ?? "Изменения сохранены.";
        void action.run(async () => text);
        return "";
      }} onCancel={() => setOpen(undefined)} />;
    if (open.kind === "settle") return <SettleForm key={row.id} row={row.source} today={props.today} busy={action.busy}
      loadChoices={choices(key)} onCancel={() => setOpen(undefined)}
      submit={input => run(() => props.settleCompensation(key, input), "Трата отмечена компенсированной.")} />;
    return <form className="ledger-expense-check" aria-label={`К компенсации: ${row.supplier}`}
      onSubmit={event => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        run(() => props.requestCompensation(key, dataValue(values, "client")), "Трата отмечена к компенсации.");
      }}>
      <fieldset disabled={action.busy}>
        <FieldGrid>
          <Field label="Компенсирует клиент">{control => <select {...control} name="client" required defaultValue={clients[0]?.id}>
            {clients.map(client => <option key={client.id} value={client.id}>{client.name}</option>)}
          </select>}</Field>
        </FieldGrid>
        <div className="ledger-expense-actions">
          <Button rank="secondary" type="submit">Отметить к компенсации</Button>
          <Button rank="quiet" onClick={() => setOpen(undefined)}>Отменить</Button>
        </div>
      </fieldset>
    </form>;
  }

  function moved(date: string) {
    const target = savedMonth(date, month);
    if (!target || dueOnly || !props.showMonth) return undefined;
    props.showMonth(target.month, target.notice);
    return target.notice;
  }

  const tableRows: TableRow[] = table.map(row => ({
    id: row.id,
    cells: {
      date: row.date, supplier: <span className="ledger-expense-supplier"><strong>{row.supplier}</strong><small>{row.basis}</small></span>,
      amount: row.vat ? <span className="ledger-expense-supplier"><span>{row.amount}</span><small>{row.vat}</small></span> : row.amount,
      spent: <span className="ledger-expense-mark" aria-label={row.spent === "✓ выписка" ? "Потрачено, связано со списанием из выписки" : "Расход учтён; оплата не привязана к списанию в выписке"}>{row.spent}</span>,
      invoice: row.original && props.openOriginal
        ? <span className="ledger-expense-mark"><span aria-hidden="true">✓</span>
          <Button rank="quiet" disabled={action.busy} aria-label={`Открыть инвойс ${row.original.name}`}
            onClick={() => void action.run(async () => { await props.openOriginal!(row.original!); return "Оригинал открыт."; })}>Открыть</Button></span>
        : row.invoice ? "✓" : <span className="ledger-expense-muted">нет</span>,
      compensation: row.compensation.state === "none" ? <span className="ledger-expense-muted">{row.compensation.label}</span>
        : <span className="ledger-expense-supplier">
          <span><span className="ledger-badge" {...row.compensation.tone ? { "data-tone": row.compensation.tone } : {}}>{row.compensation.label}</span></span>
          <small>{[row.compensation.client, row.compensation.note].filter(Boolean).join(" · ")}</small>
          {row.compensation.tax && <small>{row.compensation.tax}</small>}
          {row.compensation.warning && <small className="ledger-expense-warning">{row.compensation.warning}</small>}
        </span>,
      action: actionsOf(row),
    },
    detailTitle: `${row.supplier} · ${row.date}`,
    detail: detailOf(row),
  }));
  const caption = dueOnly ? "Траты к компенсации" : `Расходы за ${monthText.toLowerCase()}`;

  return <section className="ledger-expenses" aria-label="Расходы и компенсации">
    <div className="ledger-expenses-head">
      <h2>{dueOnly ? "Траты к компенсации" : `Расходы · ${monthText}`}</h2>
      <div className="ledger-expense-actions">
        <Button rank="secondary" aria-pressed={dueOnly} onClick={() => setDueOnly(value => !value)}>К компенсации</Button>
        <Button rank="primary" aria-expanded={creating} disabled={ledger.status !== "ready"} onClick={() => setCreating(value => !value)}>Новый расход</Button>
      </div>
    </div>
    {lines.length > 0 && <ul className="ledger-expense-summary" aria-label="Итог компенсаций">{lines.map(line => <li key={line}>{line}</li>)}</ul>}
    {creating && <ExpenseForm key={place} place={place} projects={projects} generalAllowed={props.generalAllowed} clients={clients}
      initialClient={props.defaultClientId} newExpenseId={props.newExpenseId}
      submit={async (value, clientId) => {
        await props.createExpense(value, clientId ?? null);
        return moved(value.date) ?? "Расход сохранён.";
      }} onCancel={() => setCreating(false)} />}
    <Tabs label="Виды расходов" tabs={tabs} active={tab} onChange={setTab}>
      {ledger.status === "loading" && <p role="status">Загрузка расходов…</p>}
      {ledger.status === "error" && <Notice tone="error">{ledger.message}</Notice>}
      {ledger.status === "ready" && (table.length
        ? <DataTable label={caption} columns={columns} groups={[
          { id: "rows", rows: tableRows },
          { id: "total", rows: [{ id: "total", cells: {
            date: <strong>{dueOnly ? "Итого к компенсации" : "Итого за месяц"}</strong>,
            amount: <strong>{totals.map(total => <span key={total} className="ledger-expense-total">{total}</span>)}</strong>,
            spent: totals.length > 1 ? "по валютам, без пересчёта" : "",
          } }] },
        ]} />
        : <EmptyState>{dueOnly ? "Трат к компенсации нет." : `За ${monthText.toLowerCase()} расходов нет.`}</EmptyState>)}
    </Tabs>
    {action.feedback}
  </section>;
}
