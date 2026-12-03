import { currencyPlaces } from "../../core/money.ts";
import type { Expense, Original } from "../../core/expenses/contracts.ts";
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import type { Compensation } from "./expenses.tsx";

export const expenseCategories: Record<Expense["category"], string> = {
  equipment: "Оборудование",
  accountant: "Бухгалтер",
  tax: "Налоги",
  ai_subscription: "Подписка на ИИ",
  other: "Прочее",
};

export interface ExpenseRow {
  id: string;
  date: string;
  supplier: string;
  category: string;
  basis: string;
  minor: string;
  currency: string;
  amount: string;
  /** `база · ставка · налог`, or a dash without IVA. */
  vat: string;
  original?: Original;
  compensation: "Подтверждена" | "Ждёт подтверждения" | "—";
  /** The receipt still to confirm. */
  claim?: Compensation;
}

const money = (minor: string, currency: string) => amount(minor, currency, currencyPlaces(currency));

/** The month's expenses, newest first, with IVA, the first original and the receipt compensation state. */
export function expenseRows({ month, expenses, originals, compensations }: {
  month: string; expenses: readonly Expense[]; originals: readonly Original[]; compensations: readonly Compensation[];
}): ExpenseRow[] {
  return expenses.filter(row => row.date.startsWith(`${month}-`))
    .sort((a, b) => b.date.localeCompare(a.date) || a.supplier.localeCompare(b.supplier, "ru"))
    .map(row => {
      const claims = compensations.filter(claim => claim.expenseId === row.id);
      const pending = claims.find(claim => claim.status === "pending");
      return {
        id: row.id, date: formatDay(row.date), supplier: row.supplier, category: expenseCategories[row.category], basis: row.basis,
        minor: row.minor, currency: row.currency, amount: money(row.minor, row.currency),
        vat: row.vat ? `${money(row.vat.baseMinor, row.currency)} · ${row.vat.rate} % · ${money(row.vat.vatMinor, row.currency)}` : "—",
        original: originals.find(item => item.expenseId === row.id),
        compensation: pending ? "Ждёт подтверждения" : claims.length ? "Подтверждена" : "—",
        ...pending ? { claim: pending } : {},
      };
    });
}

/** The month's total per currency, the larger sum first; currencies are never added together. */
export function expenseTotals(rows: readonly Pick<ExpenseRow, "minor" | "currency">[]) {
  const sums = new Map<string, bigint>();
  for (const row of rows) sums.set(row.currency, (sums.get(row.currency) ?? 0n) + BigInt(row.minor));
  return [...sums].sort(([, a], [, b]) => (b > a ? 1 : b < a ? -1 : 0)).map(([currency, minor]) => money(minor.toString(), currency));
}

const monthsIn = ["январе", "феврале", "марте", "апреле", "мае", "июне", "июле", "августе", "сентябре", "октябре", "ноябре", "декабре"];

/** The month a saved expense belongs to and the notice, when it is not the month the table shows. */
export function savedMonth(date: string, shown: string) {
  const month = date.slice(0, 7);
  if (month === shown) return undefined;
  return { month, notice: `Расход сохранён в ${monthsIn[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}.` };
}
