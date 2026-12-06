import { currencyPlaces } from "../../core/money.ts";
import type { OverviewSummary } from "../../core/workspace/overview.ts";
import { formatDay, monthTitle } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";

export type Tone = "success" | "warning" | "error";
/** `compensation`: the expenses screen filtered to «К компенсации». */
export type OverviewTarget = "bank" | "close" | "time" | "invoices" | "tax" | "expenses" | "compensation";

export interface Metric { id: "received" | "spent" | "difference"; label: string; value: string; tone: Tone; note?: string }

const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
const monthText = (id: string) => lower(monthTitle(id));
const chosen = (summary: OverviewSummary) => summary.months.at(-1) ?? { id: "", receivedMinor: "0", spentMinor: "0" };

/** «Поступления», «Расходы», «Разница» of the chosen month in the contract's currency. */
export function metrics(summary: OverviewSummary): Metric[] {
  const { receivedMinor, spentMinor } = chosen(summary);
  const difference = BigInt(receivedMinor) - BigInt(spentMinor);
  const other = summary.otherExpenses.map(row => amount(row.minor, row.currency)).join(", ");
  const notes = [
    summary.general?.included && BigInt(summary.general.minor) > 0n ? `в том числе общие: ${amount(summary.general.minor, summary.currency)}` : "",
    other ? `и ${other} в другой валюте, не пересчитаны` : "",
  ].filter(Boolean).join("; ");
  return [
    { id: "received", label: "Поступления", value: amount(receivedMinor, summary.currency), tone: "success" },
    { id: "spent", label: "Расходы", value: amount(spentMinor, summary.currency), tone: "warning",
      ...notes ? { note: notes } : {} },
    { id: "difference", label: "Разница", value: amount(difference.toString(), summary.currency), tone: difference < 0n ? "error" : "success" },
  ];
}

/** Whole currency units, rounded half up, for a bar's label. */
const whole = (minor: string, currency: string) => {
  const value = BigInt(minor);
  if (value > 0n && value < 100n) return `<\u00a0${amount("1", currency, 0)}`;
  return amount(((value + 50n) / 100n).toString(), currency, 0);
};

/** The business's general expenses when several autónomo clients share them: shown apart, deducted from none. */
export function generalLine(summary: OverviewSummary) {
  const general = summary.general;
  if (!general || general.included || BigInt(general.minor) === 0n) return undefined;
  if (general.among === "businesses") return `Общие расходы: ${amount(general.minor, summary.currency)}, не распределены между предпринимателями`;
  return `Общие расходы предпринимателя: ${amount(general.minor, summary.currency)}, не распределены`;
}

/** Bars by month: the last three always, the three before them only where the chart is wide and they hold data. */
export function chartGroups(summary: OverviewSummary) {
  // The earlier months join only when they hold something: three empty months would take half the chart.
  const earlier = summary.months.slice(0, -3);
  const shown = earlier.some(row => row.receivedMinor !== "0" || row.spentMinor !== "0") ? summary.months : summary.months.slice(-3);
  const count = shown.length;
  return shown.map((row, index) => ({
    id: row.id, label: monthTitle(row.id).split(" ")[0], wide: index < count - 3,
    values: [
      { series: "received" as const, minor: row.receivedMinor, label: amount(row.receivedMinor, summary.currency), short: whole(row.receivedMinor, summary.currency) },
      { series: "spent" as const, minor: row.spentMinor, label: amount(row.spentMinor, summary.currency), short: whole(row.spentMinor, summary.currency) },
    ],
  }));
}

/** `month`: the month the row is about; following the row opens the section on it. */
export interface PendingRow { id: string; title: string; detail: string; value?: string; status?: string; target: OverviewTarget; month?: string }

const plural = (count: number, one: string, few: string, many: string) => {
  const tens = count % 100;
  const units = count % 10;
  return tens >= 11 && tens <= 14 ? many : units === 1 ? one : units >= 2 && units <= 4 ? few : many;
};
const stepLabels = { time: "Время собрано", meetings: "Встречи разобраны", calculation: "Расчёт" } as const;

/**
 * What waits for the owner, most urgent first: unreconciled statements, the unclosed month and its step,
 * waiting meetings, invoices to issue and to be paid, tax dates within 30 days.
 */
export function pendingRows(summary: OverviewSummary, extra: {
  account: string; month: string; today: string;
  unpaid?: { unpaid: number; partial: number } | null;
  taxDates?: readonly string[];
}): PendingRow[] {
  const rows: PendingRow[] = [];
  for (const row of [...summary.bank].sort((a, b) => b.month.localeCompare(a.month))) {
    rows.push({ id: `bank:${row.month}`, title: `${extra.account} · ${summary.currency}`, detail: `Выписка за ${monthText(row.month)}`,
      value: amount(row.minor, summary.currency),
      status: `Ожидает подтверждения · ${row.count} ${plural(row.count, "операция", "операции", "операций")}`, target: "bank", month: row.month });
  }
  rows.push(...payrollRows(summary));
  if (summary.close && summary.close.step !== "closed") {
    rows.push({ id: "close", title: `Закрытие · ${monthText(extra.month)}`, detail: `Шаг «${stepLabels[summary.close.step]}»`, target: "close", month: extra.month });
  }
  if (summary.meetings) rows.push({ id: "meetings", title: "Встречи ждут действия", detail: `Без решения: ${summary.meetings}`, target: "time", month: extra.month });
  if (summary.unassignedMeetings) {
    rows.push({ id: "unassigned", title: "Встречи без задачи", detail: `Без задачи: ${summary.unassignedMeetings} · закрытию не мешают`, target: "time", month: extra.month });
  }
  for (const check of summary.checks) {
    rows.push({ id: `check:${check.id}`, title: check.title, detail: `Проверка месяца · ${monthText(extra.month)}`,
      target: check.id === "expenses" ? "expenses" : "bank", month: extra.month });
  }
  if (summary.compensation?.due.length) {
    rows.push({ id: "compensation", title: "К компенсации", detail: `${summary.compensation.client} · траты ждут возмещения`,
      value: summary.compensation.due.map(row => amount(row.minor, row.currency, currencyPlaces(row.currency))).join(" · "), target: "compensation" });
  }
  for (const invoice of summary.invoicesToIssue) {
    rows.push({ id: `issue:${invoice.month}`, title: "Счёт к выставлению",
      detail: `Расчёт за ${monthText(invoice.month)} · версия ${invoice.version}${invoice.draft ? " · черновик счёта есть" : ""}`,
      target: "invoices", month: invoice.month });
  }
  if (extra.unpaid && extra.unpaid.unpaid + extra.unpaid.partial > 0) {
    rows.push({ id: "unpaid", title: "Счета к оплате", detail: `Не оплачено: ${extra.unpaid.unpaid} · частично: ${extra.unpaid.partial}`, target: "bank" });
  }
  const horizon = new Date(`${extra.today}T00:00:00Z`);
  horizon.setUTCDate(horizon.getUTCDate() + 30);
  const until = horizon.toISOString().slice(0, 10);
  for (const day of [...new Set(extra.taxDates ?? [])].sort()) {
    if (day >= extra.today && day <= until) rows.push({ id: `tax:${day}`, title: "Налоговый срок", detail: formatDay(day), target: "tax" });
  }
  return rows;
}

/** An employment contract's payroll: months without a payslip, payments not received or late, receipts to decide on. */
function payrollRows({ payroll, currency }: OverviewSummary): PendingRow[] {
  if (!payroll) return [];
  const rows: PendingRow[] = [...payroll.missingPayslips].sort((a, b) => b.localeCompare(a)).map(month => ({
    id: `payslip:${month}`, title: "Нет расчётного листка", detail: `За ${monthText(month)}`, target: "bank" as const, month,
  }));
  if (payroll.notReceived.count) {
    rows.push({ id: "payroll:missing", title: "Зарплата не получена", detail: `Выплат по листкам: ${payroll.notReceived.count}`,
      value: amount(payroll.notReceived.minor, currency), target: "bank" });
  }
  if (payroll.late.count) {
    rows.push({ id: "payroll:late", title: "Зарплата с задержкой",
      detail: `Выплат: ${payroll.late.count} · до ${payroll.late.maxDays} ${plural(payroll.late.maxDays, "дня", "дней", "дней")}`,
      value: amount(payroll.late.minor, currency), target: "bank" });
  }
  if (payroll.withoutPayslip.count) {
    rows.push({ id: "payroll:unmatched", title: "Поступления без листка", detail: `Ждут решения: ${payroll.withoutPayslip.count}`,
      value: amount(payroll.withoutPayslip.minor, currency), target: "bank" });
  }
  return rows;
}

const actions: Record<OverviewTarget, string> = {
  bank: "К сверке", close: "К закрытию месяца", time: "К встречам", invoices: "К счетам", tax: "К налоговому планированию",
  expenses: "К расходам", compensation: "К тратам к компенсации",
};

/** The screen's one primary action: the reconciliation when a statement waits, otherwise the most urgent row. */
export function primaryRow(rows: readonly PendingRow[]) {
  const first = rows.find(row => row.target === "bank") ?? rows[0];
  return first ? { label: actions[first.target], target: first.target, month: first.month } : null;
}

export const targetAction = (target: OverviewTarget) => actions[target];
