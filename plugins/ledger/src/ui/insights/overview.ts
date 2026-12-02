import { createElement as h } from "react";
import type { BankOperation } from "../../core/reconciliation/csv.ts";
import { money } from "../expense-reconciliation/controls.ts";
import { LoadState } from "../overview-import/primitives.ts";
import type { ScreenState } from "../overview-import/types.ts";
import { CashOverview } from "./cash-overview.tsx";
import { AmountChart, type ChartColumn } from "./amount-chart.ts";

type Minor = BankOperation["minor"];

export type OverviewCurrencyAggregates = {
  currency: BankOperation["currency"];
  periods: readonly {
    id: string;
    label: string;
    receivedMinor: Minor | null;
    spentMinor: Minor | null;
  }[];
  payments: {
    periodLabel: string;
    paid: number | null;
    partial: number | null;
    unpaid: number | null;
  } | null;
};

export type OverviewInsightsProps = {
  state: ScreenState<readonly OverviewCurrencyAggregates[]>;
  month?: string;
};

const cashColumns = [
  { label: "Поступления", series: "actual" },
  { label: "Расходы", series: "forecast" },
] as const satisfies readonly ChartColumn[];

const paymentColumns = [
  { label: "Оплачены", series: "actual", tone: "success" },
  { label: "Оплачены частично", series: "threshold", tone: "warning" },
  { label: "Не оплачены", series: "forecast", tone: "error" },
] as const satisfies readonly ChartColumn[];

export function OverviewInsights({ state, month }: OverviewInsightsProps) {
  const empty = "Нет подтверждённых данных за период.";
  const charts = state.status === "ready" ? state.data.flatMap(({ currency, periods, payments }) => {
    const cash = periods.some(row => row.receivedMinor !== null || row.spentMinor !== null);
    const counts = payments && [payments.paid, payments.partial, payments.unpaid].map(count =>
      count !== null && Number.isSafeInteger(count) && count >= 0 ? count.toString() : null);
    return [
      month ? h(CashOverview, { key: `cash-${currency}`, currency, periods, month })
        : cash && h(AmountChart, {
        key: `cash-${currency}`, title: `Поступления и расходы · ${currency}`,
        rowTitle: "Период", columns: cashColumns,
        rows: periods.map(({ id, label, receivedMinor, spentMinor }) => ({
          id, label, values: [receivedMinor, spentMinor],
        })),
        format: amount => money(amount, currency),
      }),
      payments && counts?.some(count => count !== null) && h(AmountChart, {
        key: `payments-${currency}`, title: `Статус оплаты счетов · ${currency}`, note: payments.periodLabel,
        rowTitle: "Период", columns: paymentColumns,
        rows: [{ id: currency, label: payments.periodLabel, values: counts }],
        format: value => BigInt(value).toLocaleString("ru-RU"),
      }),
    ].filter(Boolean);
  }) : [];
  return h("div", { className: month ? "ledger-cash-overview" : "ledger-overview-insights ledger-theme" },
    charts.length ? charts
      : h(LoadState, { status: state.status === "ready" ? "empty" : state.status, empty }));
}
