import type { PayrollView } from "../../core/payroll/contract.ts";
import { formatDay, monthTitle } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";

export type PayrollPayment = PayrollView["months"][number]["payments"][number];
export type PayrollReceipt = PayrollView["unmatched"][number];
export type Tone = "success" | "warning" | "error" | undefined;

export const days = (count: number) => {
  const tens = Math.abs(count) % 100;
  const units = Math.abs(count) % 10;
  return `${count} ${tens >= 11 && tens <= 14 ? "дней" : units === 1 ? "день" : units >= 2 && units <= 4 ? "дня" : "дней"}`;
};

/** «Получено», «Получено с задержкой 13 дней», «Ожидается», «Не получено»; a manual link says so. */
export function paymentState(payment: PayrollPayment): { text: string; tone: Tone } {
  const manual = payment.manual ? " · вручную" : "";
  switch (payment.state) {
    case "received": return { text: `Получено${manual}`, tone: "success" };
    case "late": return { text: `Получено с задержкой ${days(payment.delayDays ?? 0)}${manual}`, tone: "warning" };
    case "expected": return { text: "Ожидается", tone: undefined };
    case "missing": return { text: "Не получено", tone: "error" };
  }
}

export function monthLabel({ month, status }: Pick<PayrollView["months"][number], "month" | "status">) {
  const title = monthTitle(month);
  if (status === "unrecognized") return `${title} · листок не распознан, в сверке не участвует`;
  if (status === "missing") return `${title} · нет листка`;
  return title;
}

export const receiptLabel = (row: Pick<PayrollReceipt, "date" | "minor" | "description">, currency: string) =>
  `${formatDay(row.date)} · ${amount(row.minor, currency)} · ${row.description}`;

/**
 * Receipts a payment may be linked to by hand: the same amount first, those marked «не зарплата» after the rest,
 * then by distance from the payroll date.
 */
export function linkChoices(unmatched: readonly PayrollReceipt[], payment: PayrollPayment, currency: string) {
  const distance = (date: string) => Math.abs(Date.parse(date) - Date.parse(payment.date));
  return [...unmatched]
    .sort((a, b) => Number(b.minor === payment.minor) - Number(a.minor === payment.minor)
      || Number(a.mark?.kind === "notSalary") - Number(b.mark?.kind === "notSalary") || distance(a.date) - distance(b.date))
    .map(row => ({ id: row.id, label: receiptLabel(row, currency) }));
}

/**
 * The receipt's mark as a badge. A link left on an unmatched receipt either points at a payment that left the payslips
 * or at one another receipt already closes (`payments`: the keys of payments in the payslips); the owner may clear it.
 */
export function receiptMark(row: PayrollReceipt, payments: ReadonlySet<string> = new Set()): { text: string; tone: Tone } | null {
  const mark = row.mark;
  if (mark?.kind === "salary") return { text: `Зарплата за ${monthTitle(mark.month).toLowerCase()}`, tone: "success" };
  if (mark?.kind === "notSalary") return { text: "Не зарплата", tone: undefined };
  if (mark?.kind === "link") {
    const [number, date] = mark.payment.split("/");
    if (payments.has(mark.payment)) {
      return { text: `Конфликт привязок: выплату № ${number} от ${formatDay(date)} уже закрывает другое поступление`, tone: "warning" };
    }
    return { text: `Привязка к выплате, которой больше нет (№ ${number} от ${formatDay(date)})`, tone: "warning" };
  }
  return row.similar ? { text: "Похоже на зарплату", tone: "warning" } : null;
}

/** The screen's month: that month's payslip payments and receipts dated in it; `null` («Все месяцы») shows everything. */
export function forMonth<T extends Pick<PayrollView, "months" | "unmatched">>(view: T, month: string | null): T {
  if (!month) return view;
  return { ...view, months: view.months.filter(row => row.month === month), unmatched: view.unmatched.filter(row => row.date.startsWith(`${month}-`)) };
}
