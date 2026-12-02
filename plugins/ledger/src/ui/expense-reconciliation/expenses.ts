import { currencyPlaces } from "../../core/money.ts";
import { createElement as h, useState, type SyntheticEvent } from "react";
import { expense, expenseVatRates, generalExpenseProject, type Expense, type Original } from "../../core/expenses/contracts.ts";
import { card, dataValue, field, listState, minorUnits, money, rows, useAction, type Rows } from "./controls.ts";
import { DateField } from "../kit/date-field.tsx";

export type Compensation = Pick<Expense, "projectId" | "minor" | "currency"> & {
  expenseId: Expense["id"];
  receiptId: Original["id"];
  receiptName: Original["name"];
  status: "pending" | "confirmed";
};

export type ConfirmCompensation = Omit<Compensation, "status" | "receiptName">;

export interface ExpensesProps {
  projectId: string;
  expenses: Rows<Expense>;
  /** The source supplies the agreed receipt amount and persisted confirmation status. */
  compensations: Rows<Compensation>;
  confirmCompensation: (value: ConfirmCompensation) => Promise<void>;
  newExpenseId: () => string;
  saveExpense: (value: Expense) => Promise<Expense>;
}

const supportedCurrencies = new Set(Intl.supportedValuesOf("currency"));

const categories: Record<Expense["category"], string> = {
  equipment: "Оборудование",
  accountant: "Бухгалтер",
  tax: "Налоги",
  ai_subscription: "Подписка на ИИ",
  other: "Прочее",
};

export function ExpenseScopePicker({ visible, general, onChange }: {
  visible: boolean; general: boolean; onChange: (general: boolean) => void;
}) {
  if (!visible) return null;
  return h("div", { className: "ledger-expense-scope", role: "group", "aria-label": "Виды расходов" },
    h("button", { type: "button", "aria-pressed": !general, onClick: () => onChange(false) }, "Расходы проекта"),
    h("button", { type: "button", "aria-pressed": general, onClick: () => onChange(true) }, "Общие расходы"));
}

export function Expenses(props: ExpensesProps) {
  return h(ExpenseProject, { ...props, key: props.projectId });
}

function ExpenseProject({ projectId, expenses, compensations, confirmCompensation, newExpenseId, saveExpense }: ExpensesProps) {
  const action = useAction();
  const [draftId, setDraftId] = useState<string>();
  const general = projectId === generalExpenseProject;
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
  const records = rows(expenses).filter(row => row.projectId === projectId);
  const claims = rows(compensations).filter(claim =>
    claim.projectId === projectId && records.some(record => record.id === claim.expenseId));
  const claimState: Rows<Compensation> = compensations.status === "ready" ? { status: "ready", rows: claims } : compensations;
  const expenseState: Rows<Expense> = expenses.status === "ready" ? { status: "ready", rows: records } : expenses;
  return h("div", { className: "ledger-records" },
    card(general ? "Общие расходы" : "Расходы проекта",
      listState(expenseState, "Расходов пока нет."),
      ...records.map(row => h("div", { className: "ledger-record-row", key: row.id },
        h("div", null, h("strong", null, row.supplier),
          h("small", null, `${row.date} · ${categories[row.category]} · ${row.basis}`),
          row.vat && h("small", null, vatBreakdown(row.vat, row.currency))),
        h("strong", null, money(row.minor, row.currency, currencyPlaces(row.currency)))))),
    !general && card("Компенсации по чекам",
      listState(claimState, "Нет компенсаций по чекам."),
      ...claims.map(claim => h(ReceiptConfirmation, {
        key: JSON.stringify([claim.expenseId, claim.receiptId, claim.minor, claim.currency]),
        claim, confirmCompensation,
      }))),
    card("Новый расход",
      h("form", {
        noValidate: true,
        onInput: (event: SyntheticEvent<HTMLFormElement>) => {
          for (const input of event.currentTarget.querySelectorAll<HTMLInputElement>("input:invalid")) {
            if (input.name === "currency" && !supportedCurrencies.has(input.value.trim().toUpperCase())) continue;
            if (input.validity.customError) input.setCustomValidity("");
          }
        },
        onSubmit: (event: SyntheticEvent<HTMLFormElement>) => {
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
            return "Расход сохранён.";
          });
        },
      },
        h("fieldset", { disabled: action.busy || expenses.status !== "ready" },
          h("div", { className: "ledger-record-fields" },
            field("Поставщик", id => h("input", { id, name: "supplier", required: true, maxLength: 255 })),
            field("Категория", id => h("select", { id, name: "category", defaultValue: "other" },
              Object.entries(categories).map(([id, label]) => h("option", { value: id, key: id }, label)))),
            field("Дата расхода", id => h(DateField, { id, name: "date", required: true })),
            ...(general ? [
              field("База", id => h("input", { id, name: "base", inputMode: "decimal", required: true, maxLength: 24,
                value: base, onChange: event => { setBase(event.currentTarget.value); setEditedVat(undefined); } })),
              field("Ставка IVA", id => h("select", { id, value: rate, onChange: (event: SyntheticEvent<HTMLSelectElement>) => {
                const next = expenseVatRates.find(value => value === event.currentTarget.value);
                if (next !== undefined) setRate(next);
                setEditedVat(undefined);
              } }, expenseVatRates.map(value => h("option", { value, key: value }, `${value} %`)))),
              field("IVA", id => h("input", { id, name: "iva", inputMode: "decimal", required: true, maxLength: 24,
                value: iva, onChange: event => setEditedVat(event.currentTarget.value) })),
              field("Сумма", id => h("input", { id, value: total, readOnly: true })),
            ] : [field("Сумма расхода", id => h("input", { id, name: "amount", inputMode: "decimal", required: true, maxLength: 24 }))]),
            field("Валюта", id => h("input", { id, name: "currency", required: true, maxLength: 3,
              ...(general ? { value: currency, onChange: event => { setCurrency(event.currentTarget.value); setEditedVat(undefined); } }
                : { defaultValue: "EUR" }) })),
            field("Основание", id => h("textarea", { id, name: "basis", required: true, maxLength: 2000, rows: 2 }))),
          h("button", { type: "submit", className: "ledger-record-primary" }, "Сохранить расход")),
        action.feedback)));
}

function vatBreakdown(vat: NonNullable<Expense["vat"]>, currency: string) {
  const places = currencyPlaces(currency);
  return `База ${money(vat.baseMinor, currency, places)} · IVA ${vat.rate} % ${money(vat.vatMinor, currency, places)}`;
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

function decimalAmount(minor: bigint, places: number) {
  const digits = minor.toString().padStart(places + 1, "0");
  return places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
}

function ReceiptConfirmation({ claim, confirmCompensation }: {
  claim: Compensation;
  confirmCompensation: ExpensesProps["confirmCompensation"];
}) {
  const action = useAction();
  const { projectId, expenseId, receiptId, receiptName, currency, minor, status } = claim;
  const places = currencyPlaces(currency);
  const amount = money(minor, currency, places);
  return h("div", { className: "ledger-search-results" },
    h("div", { className: "ledger-record-row" },
      h("strong", null, receiptName),
      h("span", null, amount)),
    status === "confirmed"
      ? h("p", { role: "status" }, "Компенсация подтверждена")
      : h("form", { onSubmit: (event: SyntheticEvent<HTMLFormElement>) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        void action.run(async () => {
          const entered = minorUnits(dataValue(values, "amount"), places, 18);
          if (entered !== minor) throw new Error(`Сумма отличается от чека. По чеку ${amount}.`);
          await confirmCompensation({ projectId, expenseId, receiptId, minor: entered, currency });
        });
      } },
        h("fieldset", { disabled: action.busy },
          field("Сумма по чеку", id => h("input", { id, name: "amount", inputMode: "decimal", required: true, maxLength: 24 })),
          h("button", { type: "submit", className: "ledger-record-primary" }, "Подтвердить чек")),
        action.busy && h("p", { role: "status" }, "Подтверждение чека…"),
        action.feedback));
}
