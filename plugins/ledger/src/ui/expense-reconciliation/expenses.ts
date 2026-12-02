import { createElement as h, useState, type SyntheticEvent } from "react";
import { expense, type Expense, type Original } from "../../core/expenses/contracts.ts";
import { card, dataValue, field, listState, minorUnits, money, rows, useAction, type Rows } from "./controls.ts";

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

const categories: Record<Expense["category"], string> = {
  equipment: "Оборудование",
  accountant: "Бухгалтер",
  tax: "Налоги",
  ai_subscription: "Подписка на ИИ",
  other: "Прочее",
};

function currencyPlaces(currency: string) {
  return new Intl.NumberFormat("ru-RU", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

export function Expenses(props: ExpensesProps) {
  return h(ExpenseProject, { ...props, key: props.projectId });
}

function ExpenseProject({ projectId, expenses, compensations, confirmCompensation, newExpenseId, saveExpense }: ExpensesProps) {
  const action = useAction();
  const [draftId, setDraftId] = useState<string>();
  const records = rows(expenses).filter(row => row.projectId === projectId);
  const claims = rows(compensations).filter(claim =>
    claim.projectId === projectId && records.some(record => record.id === claim.expenseId));
  const claimState: Rows<Compensation> = compensations.status === "ready" ? { status: "ready", rows: claims } : compensations;
  const expenseState: Rows<Expense> = expenses.status === "ready" ? { status: "ready", rows: records } : expenses;
  return h("div", { className: "ledger-records" },
    card("Расходы проекта",
      listState(expenseState, "Расходов пока нет."),
      ...records.map(row => h("div", { className: "ledger-record-row", key: row.id },
        h("div", null, h("strong", null, row.supplier),
          h("small", null, `${row.date} · ${categories[row.category]} · ${row.basis}`)),
        h("strong", null, money(row.minor, row.currency, currencyPlaces(row.currency)))))),
    card("Компенсации по чекам",
      listState(claimState, "Нет компенсаций по чекам."),
      ...claims.map(claim => h(ReceiptConfirmation, {
        key: JSON.stringify([claim.expenseId, claim.receiptId, claim.minor, claim.currency]),
        claim, confirmCompensation,
      }))),
    card("Новый расход",
      h("form", { onSubmit: (event: SyntheticEvent<HTMLFormElement>) => {
        event.preventDefault();
        const form = event.currentTarget;
        const values = new FormData(form);
        void action.run(async () => {
          const currency = dataValue(values, "currency").toUpperCase();
          if (!/^[A-Z]{3}$/.test(currency)) throw new Error("Укажите трёхбуквенный код валюты.");
          const id = draftId ?? newExpenseId();
          const value = expense.safeParse({
            id, projectId, currency, supplier: dataValue(values, "supplier"), date: dataValue(values, "date"),
            minor: minorUnits(dataValue(values, "amount"), currencyPlaces(currency), 18),
            category: dataValue(values, "category"), basis: dataValue(values, "basis"),
          });
          if (!value.success) throw new Error("Проверьте дату, поставщика, основание и положительную сумму расхода.");
          setDraftId(id);
          await saveExpense(value.data);
          setDraftId(undefined);
          form.reset();
          return "Расход сохранён.";
        });
      } },
        h("fieldset", { disabled: action.busy || expenses.status !== "ready" },
          h("div", { className: "ledger-record-fields" },
            field("Поставщик", id => h("input", { id, name: "supplier", required: true, maxLength: 255 })),
            field("Категория", id => h("select", { id, name: "category", defaultValue: "other" },
              Object.entries(categories).map(([id, label]) => h("option", { value: id, key: id }, label)))),
            field("Дата расхода", id => h("input", { id, name: "date", type: "date", required: true })),
            field("Сумма расхода", id => h("input", { id, name: "amount", inputMode: "decimal", required: true, maxLength: 24 })),
            field("Валюта", id => h("input", { id, name: "currency", defaultValue: "EUR", required: true, maxLength: 3 })),
            field("Основание", id => h("textarea", { id, name: "basis", required: true, maxLength: 2000, rows: 2 }))),
          h("button", { type: "submit", className: "ledger-record-primary" }, "Сохранить расход")),
        action.feedback)));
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
