import { createElement as h } from "react";
import { Counts, Empty, Row } from "./primitives.ts";
import type { ImportSummary } from "./types.ts";

const integer = new Intl.NumberFormat("ru-RU");

function money(minor: string, currency: string) {
  const amount = BigInt(minor);
  const magnitude = amount < 0n ? -amount : amount;
  const fraction = String(magnitude % 100n).padStart(2, "0");
  return `${amount < 0n ? "−" : ""}${integer.format(magnitude / 100n)},${fraction} ${currency}`;
}

function duration(value: string) {
  const seconds = BigInt(value);
  return `${integer.format(seconds / 3600n)} ч ${seconds / 60n % 60n} мин ${seconds % 60n} с`;
}

function PeriodTotals({ totals }: { totals: ImportSummary["matched"] }) {
  const periods = [...new Set([...totals.invoices, ...totals.worklogs].map(item => item.period))].sort();
  if (!periods.length) return h(Empty, { children: "Нет записей по периодам." });
  return h("div", null, periods.map(period => h("section", { key: period, className: "lo-period" },
    h("h4", null, h("time", { dateTime: period }, period)),
    totals.invoices.filter(item => item.period === period).map(item =>
      h(Row, { key: item.currency, title: `Счета · ${item.currency}`, detail: `Записей: ${item.count}`,
        end: h("strong", null, money(item.minor, item.currency)) })),
    totals.worklogs.filter(item => item.period === period).map(item =>
      h(Row, { key: item.connection, title: `Время · ${item.connection}`, detail: `Записей: ${item.count}`,
        end: h("strong", null, duration(item.seconds)) })),
  )));
}

export function ImportSummaryView({ summary }: { summary: ImportSummary }) {
  return h("div", { className: "lo-summary" },
    h(Counts, { counts: summary.counts }),
    h("h3", null, "Итог по периоду после сверки"),
    h(PeriodTotals, { totals: summary.matched }),
    h("details", null, h("summary", null, "Итог по периоду в источнике"),
      h(PeriodTotals, { totals: summary })),
    summary.differences.length > 0 && h("details", null,
      h("summary", null, "Расхождения в партии"),
      h("ul", null, summary.differences.map(({ key, action }, index) =>
        h("li", { key: index }, `${action === "conflict" ? "Конфликт" : "Устаревшая запись"} · ${key.join(" / ")}`)))),
  );
}
