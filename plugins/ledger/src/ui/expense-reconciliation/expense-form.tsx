import { useState, type FormEvent } from "react";
import { currencyPlaces } from "../../core/money.ts";
import { expense, expenseVatRates, generalExpenseProject, type Expense } from "../../core/expenses/contracts.ts";
import { Button } from "../kit/button.tsx";
import { DateField } from "../kit/date-field.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";
import { dataValue, minorUnits, useAction } from "./controls.ts";
import { clientChange, clientOptions, expenseCategories, filedNotice, romanQuarter, type Client } from "./expense-rows.ts";

const supportedCurrencies = new Set(Intl.supportedValuesOf("currency"));

export interface ExpenseFormProps {
  /** The expense to correct; absent for a new one. */
  initial?: Expense;
  /** The client the expense is marked «к компенсации» to, if any. */
  initialClient?: string;
  /** Where a new expense goes first: the general ledger or a project. */
  place: string;
  projects: readonly { id: string; name: string }[];
  generalAllowed: boolean;
  clients: readonly Client[];
  /** Names of every client, for an expense marked to a client outside the context. */
  clientNames?: readonly Client[];
  newExpenseId(): string;
  /** Saves the fields, the place and the compensation client (undefined: unchanged); returns the feedback to show. */
  submit(value: Expense, clientId: string | null | undefined): Promise<string>;
  onCancel(): void;
  /** The filed 303 that took its invoice in: its IVA edits are only facts (review 2 of the second queue, finding 2). */
  filedIn?: { year: number; quarter: number; deducted: boolean; certain?: boolean };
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

function readAmount(form: HTMLFormElement, values: FormData, name: string, places: number) {
  try {
    return minorUnits(dataValue(values, name), places, 18);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    showFieldError(form, name, error.message);
  }
}

/** A new or corrected expense: the fields, «общая или проект», and the client who reimburses it. */
export function ExpenseForm({ initial, initialClient, place: initialPlace, projects, generalAllowed, clients, clientNames = [], newExpenseId, submit, onCancel, filedIn }: ExpenseFormProps) {
  const action = useAction();
  const [draftId, setDraftId] = useState<string>();
  const [place, setPlace] = useState(initial?.projectId ?? initialPlace);
  const general = place === generalExpenseProject;
  const [currency, setCurrency] = useState(initial?.currency ?? "EUR");
  const initialPlaces = currencyPlaces(initial?.currency ?? "EUR");
  const [base, setBase] = useState(initial?.vat ? decimalAmount(BigInt(initial.vat.baseMinor), initialPlaces) : "");
  const [rate, setRate] = useState<NonNullable<Expense["vat"]>["rate"]>(initial?.vat?.rate ?? "21");
  const [editedVat, setEditedVat] = useState<string | undefined>(initial?.vat ? decimalAmount(BigInt(initial.vat.vatMinor), initialPlaces) : undefined);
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

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const code = dataValue(values, "currency").toUpperCase();
    if (!supportedCurrencies.has(code)) {
      showFieldError(form, "currency", "Укажите поддерживаемый код валюты.");
      return;
    }
    const places = currencyPlaces(code);
    const amount = readAmount(form, values, general ? "base" : "amount", places);
    if (amount === undefined) return;
    const vatMinor = general ? readAmount(form, values, "iva", places) : undefined;
    if ((general && vatMinor === undefined) || !form.reportValidity()) return;
    // What the IVA deduction depends on (art. 95, 99.Cuatro and 79.Once LIVA); empty — not set.
    const receivedOn = dataValue(values, "receivedOn");
    const percent = dataValue(values, "businessPercent");
    const facts = { ...receivedOn ? { receivedOn } : {}, ...percent ? { businessPercent: Number(percent) } : {} };
    const vat = vatMinor === undefined ? undefined : { baseMinor: amount, rate, vatMinor, ...facts };
    const fxRate = dataValue(values, "fxRate").replace(",", ".");
    const fx = code !== "EUR" && fxRate ? { rate: fxRate, on: dataValue(values, "fxOn") || dataValue(values, "date"), source: dataValue(values, "fxSource") || "Banco de España, tipo vendedor" } : undefined;
    const client = dataValue(values, "client");
    void action.run(async () => {
      const id = initial?.id ?? draftId ?? newExpenseId();
      const value = expense.safeParse({
        id, projectId: place, currency: code, supplier: dataValue(values, "supplier"), date: dataValue(values, "date"),
        minor: vat ? (BigInt(vat.baseMinor) + BigInt(vat.vatMinor)).toString() : amount,
        ...(vat ? { vat } : {}), ...(fx ? { fx } : {}),
        category: dataValue(values, "category"), basis: dataValue(values, "basis"),
      });
      if (!value.success) throw new Error("Проверьте дату, поставщика, основание, положительную сумму расхода, долю 0–100 % и курс.");
      setDraftId(id);
      // A new expense always says its client; a corrected one only when the owner changed it.
      const feedback = await submit(value.data, initial ? clientChange(initialClient, client) : client || null);
      setDraftId(undefined);
      if (!initial) {
        form.reset();
        setBase("");
        setEditedVat(undefined);
        setRate("21");
        setCurrency("EUR");
      }
      return feedback;
    });
  }

  const label = initial ? `Изменить расход ${initial.supplier}` : "Новый расход";
  return <form className="ledger-expense-form" aria-label={label} noValidate onSubmit={save} onInput={event => {
    for (const input of event.currentTarget.querySelectorAll<HTMLInputElement>("input:invalid")) {
      if (input.name === "currency" && !supportedCurrencies.has(input.value.trim().toUpperCase())) continue;
      if (input.validity.customError) input.setCustomValidity("");
    }
  }}>
    <fieldset disabled={action.busy}>
      {filedIn && <Notice tone="info" label="Счёт в составе поданной 303">{filedNotice(filedIn)}</Notice>}
      <FieldGrid>
        <Field label="Где учитывать">{control => <select {...control} name="place" value={place}
          onChange={event => setPlace(event.currentTarget.value)}>
          {(generalAllowed || place === generalExpenseProject) && <option value={generalExpenseProject}>Общие расходы</option>}
          {projects.map(project => <option key={project.id} value={project.id}>Проект {project.name}</option>)}
        </select>}</Field>
        <Field label="Поставщик">{control => <input {...control} name="supplier" required maxLength={255} defaultValue={initial?.supplier} />}</Field>
        <Field label="Категория">{control => <select {...control} name="category" defaultValue={initial?.category ?? "other"}>
          {Object.entries(expenseCategories).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
        </select>}</Field>
        <Field label="Дата расхода">{control => <DateField {...control} name="date" required defaultValue={initial?.date} />}</Field>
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
          <Field label="Счёт получен" hint={filedIn ? `Сведение: вычет по счёту — в составе 303 за ${romanQuarter[filedIn.quarter - 1]} квартал ${filedIn.year}`
            : "Вычет IVA — с квартала получения (ст. 99.Cuatro LIVA); пусто — не задано"}>{control =>
            <DateField {...control} name="receivedOn" defaultValue={initial?.vat?.receivedOn} />}</Field>
          <Field label="Доля делового использования, %" hint="Пусто — не задано (вычет полный); легковой авто — презумпция 50 % (ст. 95 LIVA)">{control =>
            <input {...control} name="businessPercent" inputMode="numeric" maxLength={3} defaultValue={initial?.vat?.businessPercent?.toString()} />}</Field>
        </> : <Field label="Сумма расхода">{control => <input {...control} name="amount" inputMode="decimal" required maxLength={24}
          defaultValue={initial ? decimalAmount(BigInt(initial.minor), initialPlaces) : undefined} />}</Field>}
        <Field label="Валюта">{control => <input {...control} name="currency" required maxLength={3} value={currency}
          onChange={event => { setCurrency(event.currentTarget.value); setEditedVat(undefined); }} />}</Field>
        {currencyCode !== "EUR" && <>
          <Field label="Курс EUR за единицу на дату devengo" hint="Курс продажи Banco de España (ст. 79.Once LIVA); пусто — по списанию банка">{control =>
            <input {...control} name="fxRate" inputMode="decimal" maxLength={16} defaultValue={initial?.fx?.rate} />}</Field>
          <Field label="Дата курса">{control => <DateField {...control} name="fxOn" defaultValue={initial?.fx?.on} />}</Field>
          <Field label="Источник курса">{control => <input {...control} name="fxSource" maxLength={500} defaultValue={initial?.fx?.source} />}</Field>
        </>}
        <Field label="Компенсирует клиент">{control => <select {...control} name="client" defaultValue={initialClient ?? ""}>
          <option value="">Не компенсируется</option>
          {clientOptions(clients, initialClient, clientNames).map(client => <option key={client.id} value={client.id}>{client.name}</option>)}
        </select>}</Field>
        <Field label="Основание" wide>{control => <textarea {...control} name="basis" required maxLength={2000} rows={2} defaultValue={initial?.basis} />}</Field>
      </FieldGrid>
      <div className="ledger-expense-actions">
        <Button rank="secondary" type="submit">{initial ? "Сохранить изменения" : "Сохранить расход"}</Button>
        <Button rank="quiet" onClick={onCancel}>Отменить</Button>
      </div>
    </fieldset>
    {action.feedback}
  </form>;
}
