import { createElement as h, useId } from "react";
import "./charts.css";

type Tone = "success" | "warning" | "error";
type Series = "actual" | "forecast" | "threshold";
export type ChartColumn = { label: string; series?: Series; tone?: Tone };
export type ChartRow = { id: string; label: string; values: readonly (string | null)[] };

function ratio(value: bigint, span: bigint): number {
  return Number(value * 1_000_000n / span) / 10_000;
}

export function AmountChart({ title, note, rowTitle, columns, rows, format }: {
  title: string;
  note?: string;
  rowTitle: string;
  columns: readonly ChartColumn[];
  rows: readonly ChartRow[];
  format: (value: string) => string;
}) {
  const titleId = useId();
  const values = rows.flatMap(row => row.values.flatMap((value, index) =>
    value === null || !columns[index]?.series ? [] : [BigInt(value)]));
  const minimum = values.reduce((limit, value) => value < limit ? value : limit, 0n);
  const maximum = values.reduce((limit, value) => value > limit ? value : limit, 0n);
  const span = maximum - minimum || 1n;
  const zero = ratio(-minimum, span);
  const display = (value: string | null) => value === null ? "Нет данных" : format(value);

  return h("section", { className: "ledger-chart", "aria-labelledby": titleId },
    h("h2", { id: titleId }, title),
    note && h("p", null, note),
    !values.length && h("p", null, "Нет данных для графика."),
    ...rows.map(row => h("div", { className: "ledger-chart-group", key: row.id },
      (rows.length > 1 || !note) && h("h3", null, row.label),
      h("dl", null, ...columns.map(({ label, series, tone }, index) => {
        const value = row.values[index] ?? null;
        const amount = value === null ? 0n : BigInt(value);
        return h("div", { className: "ledger-chart-value", key: label },
          h("dt", null, series && h("span", { className: "ledger-chart-key", "aria-hidden": true,
            "data-ledger-series": series, "data-ledger-chart-tone": tone }), label),
          h("dd", null, display(value)),
          series && value !== null && h("dd", { className: "ledger-chart-track", "aria-hidden": true },
            h("span", { className: "ledger-chart-axis", style: { insetInlineStart: `${zero}%` } }),
            h("span", {
              className: "ledger-chart-bar", "data-ledger-series": series, "data-ledger-chart-tone": tone,
              style: {
                insetInlineStart: `${ratio((amount < 0n ? amount : 0n) - minimum, span)}%`,
                width: `${ratio(amount < 0n ? -amount : amount, span)}%`,
              },
            })),
        );
      })))),
    rows.length > 0 && h("details", null,
      h("summary", null, "Данные таблицей"),
      h("div", { className: "ledger-chart-table", tabIndex: 0, role: "region", "aria-label": `Таблица · ${title}` },
        h("table", { "aria-labelledby": titleId },
          h("thead", null, h("tr", null, h("th", { scope: "col" }, rowTitle),
            ...columns.map(({ label }) => h("th", { key: label, scope: "col" }, label)))),
          h("tbody", null, ...rows.map(row => h("tr", { key: row.id },
            h("th", { scope: "row" }, row.label),
            ...columns.map(({ label }, index) => h("td", { key: label }, display(row.values[index] ?? null))))))))));
}
