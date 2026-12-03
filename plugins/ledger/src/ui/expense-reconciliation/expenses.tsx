import { useState, type FormEvent, type ReactNode } from "react";
import { currencyPlaces } from "../../core/money.ts";
import { expense, expenseVatRates, generalExpenseProject, type Expense, type Original } from "../../core/expenses/contracts.ts";
import { Button } from "../kit/button.tsx";
import { DataTable, type TableRow } from "../kit/data-table.tsx";
import { DateField } from "../kit/date-field.tsx";
import { monthTitle } from "../kit/dates.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";
import { Tabs } from "../kit/tabs.tsx";
import { dataValue, minorUnits, money, rows, useAction, type Rows } from "./controls.ts";
import { expenseCategories, expenseRows, expenseTotals, savedMonth, type ExpenseRow } from "./expense-rows.ts";

export type Compensation = Pick<Expense, "projectId" | "minor" | "currency"> & {
  expenseId: Expense["id"];
  receiptId: Original["id"];
  receiptName: Original["name"];
  status: "pending" | "confirmed";
};

export type ConfirmCompensation = Omit<Compensation, "status" | "receiptName">;

export interface ExpensesProps {
  projectId: string;
  /** The month of the context bar: the table shows its expenses. */
  month: string;
  expenses: Rows<Expense>;
  /** The source supplies the agreed receipt amount and persisted confirmation status. */
  compensations: Rows<Compensation>;
  /** The month's originals; absent where they are not read. */
  originals?: Rows<Original>;
  openOriginal?: (original: Original) => Promise<void>;
  confirmCompensation: (value: ConfirmCompensation) => Promise<void>;
  newExpenseId: () => string;
  saveExpense: (value: Expense) => Promise<Expense>;
  /** Moves the table to the month of an expense saved with another month's date, with the notice to show there. */
  showMonth?: (month: string, notice: string) => void;
}

const supportedCurrencies = new Set(Intl.supportedValuesOf("currency"));

/** «Расходы проекта» / «Общие расходы» as kit tabs above the table. */
export function ExpenseScope({ visible, general, onChange, children }: {
  visible: boolean; general: boolean; onChange: (general: boolean) => void; children: ReactNode;
}) {
  if (!visible) return <>{children}</>;
  return <Tabs label="Виды расходов" active={general ? "general" : "project"} onChange={id => onChange(id === "general")}
    tabs={[{ id: "project", label: "Расходы проекта" }, { id: "general", label: "Общие расходы" }]}>{children}</Tabs>;
}

export function Expenses(props: ExpensesProps) {
  return <ExpenseProject key={props.projectId} {...props} />;
}

const columns = [
  { key: "date", label: "Дата" }, { key: "supplier", label: "Поставщик" }, { key: "category", label: "Категория" },
  { key: "amount", label: "Сумма", align: "end" as const }, { key: "vat", label: "IVA (база · ставка · налог)" },
  { key: "original", label: "Оригинал" }, { key: "compensation", label: "Компенсация" }, { key: "action", label: "Действия", align: "end" as const },
];

function ExpenseProject({ projectId, month, expenses, compensations, originals, openOriginal, confirmCompensation, newExpenseId, saveExpense, showMonth }: ExpensesProps) {
  const general = projectId === generalExpenseProject;
  const [creating, setCreating] = useState(false);
  const [checking, setChecking] = useState<string>();
  const action = useAction();
  const table = expenseRows({
    month, expenses: rows(expenses).filter(row => row.projectId === projectId),
    originals: originals ? rows(originals) : [], compensations: general ? [] : rows(compensations),
  });
  const totals = expenseTotals(table);
  const tableRows: TableRow[] = table.map(row => ({
    id: row.id,
    cells: {
      date: row.date, supplier: <span className="ledger-expense-supplier"><strong>{row.supplier}</strong><small>{row.basis}</small></span>,
      category: row.category, amount: row.amount, vat: row.vat,
      original: row.original && openOriginal
        ? <Button rank="quiet" disabled={action.busy} aria-label={`Открыть оригинал ${row.original.name}`}
          onClick={() => void action.run(async () => { await openOriginal(row.original!); return "Оригинал открыт."; })}>Открыть</Button>
        : "—",
      compensation: row.compensation === "Подтверждена" ? <span className="ledger-badge" data-tone="success">Подтверждена</span>
        : row.compensation === "Ждёт подтверждения" ? <span className="ledger-badge" data-tone="warning">Ждёт подтверждения</span> : "—",
      action: row.claim ? <Button rank="quiet" aria-expanded={checking === row.id}
        onClick={() => setChecking(current => current === row.id ? undefined : row.id)}>Сверить чек</Button> : "",
    },
    detail: row.claim && checking === row.id
      ? <ReceiptConfirmation claim={row.claim} confirmCompensation={confirmCompensation} done={() => setChecking(undefined)} /> : undefined,
  }));
  const monthText = monthTitle(month);

  return <section className="ledger-expenses" aria-label={general ? "Общие расходы" : "Расходы проекта"}>
    <div className="ledger-expenses-head">
      <h2>{general ? "Общие расходы предпринимателя" : "Расходы проекта"} · {monthText}</h2>
      <Button rank="primary" aria-expanded={creating} disabled={expenses.status !== "ready"} onClick={() => setCreating(value => !value)}>Новый расход</Button>
    </div>
    {creating && <ExpenseForm projectId={projectId} general={general} newExpenseId={newExpenseId} saveExpense={saveExpense}
      month={month} showMonth={showMonth}
      onCancel={() => setCreating(false)} />}
    {expenses.status === "loading" && <p role="status">Загрузка расходов…</p>}
    {expenses.status === "error" && <Notice tone="error">{expenses.message}</Notice>}
    {!general && compensations.status === "error" && <Notice tone="error">{compensations.message}</Notice>}
    {originals?.status === "error" && <Notice tone="warning">Оригиналы расходов недоступны.</Notice>}
    {expenses.status === "ready" && (table.length
      ? <DataTable label={`Расходы за ${monthText.toLowerCase()}`} columns={columns} groups={[
        { id: "rows", rows: tableRows },
        { id: "total", rows: [{ id: "total", cells: {
          date: <strong>Итого за месяц</strong>,
          amount: <strong>{totals.map(total => <span key={total} className="ledger-expense-total">{total}</span>)}</strong>,
          vat: totals.length > 1 ? "по валютам, без пересчёта" : "",
        } }] },
      ]} />
      : <EmptyState>За {monthText.toLowerCase()} расходов нет.</EmptyState>)}
    {action.feedback}
  </section>;
}

function ExpenseForm({ projectId, general, newExpenseId, saveExpense, month, showMonth, onCancel }: Pick<ExpensesProps, "projectId" | "newExpenseId" | "saveExpense" | "month" | "showMonth"> & {
  general: boolean; onCancel(): void;
}) {
  const action = useAction();
  const [draftId, setDraftId] = useState<string>();
  const [currency, setCurrency] = useState("EUR");
  const [base, setBase] = useState("");
  const [rate, setRate] = useState<NonNullable<Expense["vat"]>["rate"]>("21");
  const [editedVat, setEditedVat] = useState<string>();
  const currencyCode = currency.trim().toUpperCase();
  let iva = editedVat ?? "";
  let total = "";
  if (general && base && supportedCurrencies.has(currencyCode)) {
    const places = currencyPlaces(currencyCode);
    try {
      const baseMinor = BigInt(minorUnits(base, places, 18));
      iva = editedVat ?? decimalAmount((baseMinor * BigInt(rate) + 50n) / 100n, places);
      total = decimalAmount(baseMinor + BigInt(minorUnits(iva, places, 18)), places);
    } catch {
      // The form validates incomplete or malformed values on submit.
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const currency = dataValue(values, "currency").toUpperCase();
    if (!supportedCurrencies.has(currency)) {
      showFieldError(form, "currency", "Укажите поддерживаемый код валюты.");
      return;
    }
    const places = currencyPlaces(currency);
    const amount = readExpenseAmount(form, values, general ? "base" : "amount", places);
    if (amount === undefined) return;
    const vatMinor = general ? readExpenseAmount(form, values, "iva", places) : undefined;
    if ((general && vatMinor === undefined) || !form.reportValidity()) return;
    const vat = vatMinor === undefined ? undefined : { baseMinor: amount, rate, vatMinor };
    void action.run(async () => {
      const id = draftId ?? newExpenseId();
      const value = expense.safeParse({
        id, projectId, currency, supplier: dataValue(values, "supplier"), date: dataValue(values, "date"),
        minor: vat ? (BigInt(vat.baseMinor) + BigInt(vat.vatMinor)).toString() : amount,
        ...(vat ? { vat } : {}),
        category: dataValue(values, "category"), basis: dataValue(values, "basis"),
      });
      if (!value.success) throw new Error("Проверьте дату, поставщика, основание и положительную сумму расхода.");
      setDraftId(id);
      await saveExpense(value.data);
      setDraftId(undefined);
      form.reset();
      if (general) {
        setBase("");
        setEditedVat(undefined);
        setRate("21");
        setCurrency("EUR");
      }
      const moved = savedMonth(value.data.date, month);
      if (moved && showMonth) {
        showMonth(moved.month, moved.notice);
        return moved.notice;
      }
      return "Расход сохранён.";
    });
  }

  return <form className="ledger-expense-form" aria-label="Новый расход" noValidate onSubmit={submit} onInput={event => {
    for (const input of event.currentTarget.querySelectorAll<HTMLInputElement>("input:invalid")) {
      if (input.name === "currency" && !supportedCurrencies.has(input.value.trim().toUpperCase())) continue;
      if (input.validity.customError) input.setCustomValidity("");
    }
  }}>
    <fieldset disabled={action.busy}>
      <FieldGrid>
        <Field label="Поставщик">{control => <input {...control} name="supplier" required maxLength={255} />}</Field>
        <Field label="Категория">{control => <select {...control} name="category" defaultValue="other">
          {Object.entries(expenseCategories).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>}</Field>
        <Field label="Дата расхода">{control => <DateField {...control} name="date" required />}</Field>
        {general ? <>
          <Field label="База">{control => <input {...control} name="base" inputMode="decimal" required maxLength={24} value={base}
            onChange={event => { setBase(event.currentTarget.value); setEditedVat(undefined); }} />}</Field>
          <Field label="Ставка IVA">{control => <select {...control} value={rate} onChange={event => {
            const next = expenseVatRates.find(value => value === event.currentTarget.value);
            if (next !== undefined) setRate(next);
            setEditedVat(undefined);
          }}>{expenseVatRates.map(value => <option key={value} value={value}>{value} %</option>)}</select>}</Field>
          <Field label="IVA">{control => <input {...control} name="iva" inputMode="decimal" required maxLength={24} value={iva}
            onChange={event => setEditedVat(event.currentTarget.value)} />}</Field>
          <Field label="Сумма">{control => <input {...control} value={total} readOnly />}</Field>
        </> : <Field label="Сумма расхода">{control => <input {...control} name="amount" inputMode="decimal" required maxLength={24} />}</Field>}
        <Field label="Валюта">{control => <input {...control} name="currency" required maxLength={3}
          {...general ? { value: currency, onChange: event => { setCurrency(event.currentTarget.value); setEditedVat(undefined); } } : { defaultValue: "EUR" }} />}</Field>
        <Field label="Основание" wide>{control => <textarea {...control} name="basis" required maxLength={2000} rows={2} />}</Field>
      </FieldGrid>
      <div className="ledger-expense-actions">
        <Button rank="secondary" type="submit">Сохранить расход</Button>
        <Button rank="quiet" onClick={onCancel}>Отменить</Button>
      </div>
    </fieldset>
    {action.feedback}
  </form>;
}

function decimalAmount(minor: bigint, places: number) {
  const digits = minor.toString().padStart(places + 1, "0");
  return places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
}

function showFieldError(form: HTMLFormElement, name: string, message: string) {
  const input = form.elements.namedItem(name);
  if (!(input instanceof HTMLInputElement)) return;
  input.setCustomValidity(message);
  input.reportValidity();
}

function readExpenseAmount(form: HTMLFormElement, values: FormData, name: string, places: number) {
  try {
    return minorUnits(dataValue(values, name), places, 18);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    showFieldError(form, name, error.message);
  }
}

/** Confirms a receipt compensation under its row: the amount typed must equal the receipt's. */
function ReceiptConfirmation({ claim, confirmCompensation, done }: {
  claim: Compensation; confirmCompensation: ExpensesProps["confirmCompensation"]; done(): void;
}) {
  const action = useAction();
  const { projectId, expenseId, receiptId, receiptName, currency, minor } = claim;
  const places = currencyPlaces(currency);
  const agreed = money(minor, currency, places);
  return <form className="ledger-expense-check" aria-label={`Чек ${receiptName}`} onSubmit={event => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    void action.run(async () => {
      const entered = minorUnits(dataValue(values, "amount"), places, 18);
      if (entered !== minor) throw new Error(`Сумма отличается от чека. По чеку ${agreed}.`);
      await confirmCompensation({ projectId, expenseId, receiptId, minor: entered, currency });
    });
  }}>
    <fieldset disabled={action.busy}>
      <p>Чек {receiptName} · {agreed}</p>
      <FieldGrid>
        <Field label="Сумма по чеку">{control => <input {...control} name="amount" inputMode="decimal" required maxLength={24} />}</Field>
      </FieldGrid>
      <div className="ledger-expense-actions">
        <Button rank="secondary" type="submit">Подтвердить чек</Button>
        <Button rank="quiet" onClick={done}>Отменить</Button>
      </div>
    </fieldset>
    {action.busy && <p role="status">Подтверждение чека…</p>}
    {action.feedback}
  </form>;
}
