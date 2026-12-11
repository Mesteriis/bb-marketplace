// The neighbours of a «Работа и счета» sub-page in the wide dashboard's right column
// (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W3b): «Месяц договора», «Счета» and «Расходы и компенсации» in a
// short form. Every sum is the month's own read (`workspace.overview`) written the way «Месяц договора» writes it;
// nothing is counted here again, and sums in different currencies are never added.
import { currencyPlaces } from "../../core/money.ts";
import type { OverviewSummary } from "../../core/workspace/overview.ts";
import { monthTitle } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import type { NearView } from "../shell/near.ts";
import { metrics } from "./model.ts";

const noData = (summary: OverviewSummary): NearView | undefined => {
  const problem = summary.problems.find(row => row.part === "money");
  return problem && { value: "нет данных", tone: "neutral", note: problem.message, rows: [] };
};
const chosenMonth = (summary: OverviewSummary) => monthTitle(summary.months.at(-1)?.id ?? "").toLowerCase();
const otherCurrencies = (summary: OverviewSummary) => summary.otherExpenses.map(row =>
  ({ label: `Расходы в ${row.currency}, не пересчитаны`, value: amount(row.minor, row.currency) }));

/** «Месяц договора» beside: the chosen month's receipts, with its expenses and the difference under them. */
export function nearMonth(summary: OverviewSummary): NearView {
  const [received, spent, difference] = metrics(summary);
  const waiting = summary.bank.find(row => row.month === summary.months.at(-1)?.id);
  return noData(summary) ?? { value: received.value, tone: "neutral", note: `Поступления · ${chosenMonth(summary)}`, rows: [
    { label: spent.label, value: spent.value }, { label: difference.label, value: difference.value }, ...otherCurrencies(summary),
    ...waiting ? [{ label: "Поступлений ждут сверки", value: String(waiting.count) }] : [],
  ] };
}

/** «Счета» beside: what the client owes on the contract by the settlements register; a negative rest is an advance. */
export function nearInvoices(summary: OverviewSummary, unpaid?: { unpaid: number; partial: number } | null): NearView {
  if (!summary.receivable) return { value: "нет данных", tone: "neutral", note: "Взаиморасчёты недоступны.", rows: [] };
  const money = (minor: string, currency: string) => amount(minor.replace("-", ""), currency, currencyPlaces(currency));
  const owed = summary.receivable.filter(row => row.minor !== "0");
  const first = owed.find(row => row.currency === summary.currency) ?? owed[0] ?? { currency: summary.currency, minor: "0", advanceMinor: "0" };
  const title = first.minor.startsWith("-") ? "Аванс клиента по договору" : "Долг клиента по договору";
  return { value: money(first.minor, first.currency), tone: "neutral", note: [title, summary.receivableWarning].filter(Boolean).join(" · "), rows: [
    ...unpaid ? [{ label: "Не оплачено счетов", value: String(unpaid.unpaid) }, { label: "Оплачено частично", value: String(unpaid.partial) }] : [],
    ...summary.receivable.filter(row => row.advanceMinor !== "0").map(row =>
      ({ label: row.currency === first.currency ? "Аванс, не зачтённый в счёт" : `Аванс в ${row.currency}, не зачтённый в счёт`, value: money(row.advanceMinor, row.currency) })),
    ...owed.filter(row => row !== first).map(row =>
      ({ label: `${row.minor.startsWith("-") ? "Аванс" : "Долг"} в ${row.currency}`, value: money(row.minor, row.currency) })),
  ] };
}

/** «Расходы и компенсации» beside: the chosen month's expenses in the contract's currency and what waits for compensation. */
export function nearExpenses(summary: OverviewSummary): NearView {
  const [, spent] = metrics(summary);
  const due = summary.compensation?.due ?? [];
  const general = summary.general;
  return noData(summary) ?? { value: spent.value, tone: "neutral", note: `Расходы · ${chosenMonth(summary)}`, rows: [
    ...due.map(row => ({ label: due.length > 1 ? `К компенсации, ${row.currency}` : "К компенсации", value: amount(row.minor, row.currency, currencyPlaces(row.currency)) })),
    ...otherCurrencies(summary),
    ...general && !general.included && BigInt(general.minor) > 0n ? [{ label: "Общие расходы, не распределены", value: amount(general.minor, summary.currency) }] : [],
  ] };
}
