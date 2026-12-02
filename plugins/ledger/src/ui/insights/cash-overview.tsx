import { useId, type CSSProperties } from "react";
import type { OverviewCurrencyAggregates } from "./overview.ts";
import { money } from "../expense-reconciliation/controls.ts";
import "./cash-overview.css";

const monthName = new Intl.DateTimeFormat("ru-RU", { month: "short", year: "numeric", timeZone: "UTC" });
const series = [
  { key: "receivedMinor", label: "Поступления", id: "actual" },
  { key: "spentMinor", label: "Расходы", id: "forecast" },
] as const;

function cashMonthLabel(id: string) {
  return monthName.format(new Date(id + "-01T00:00:00Z"));
}

function visiblePeriods(periods: OverviewCurrencyAggregates["periods"], month: string) {
  const end = new Date(month + "-01T00:00:00Z");
  return [2, 1, 0].flatMap(offset => {
    const date = new Date(end);
    date.setUTCMonth(end.getUTCMonth() - offset);
    if (date.getUTCFullYear() < 0) return [];
    const id = date.toISOString().slice(0, 7);
    return [periods.find(period => period.id === id) ?? { id, receivedMinor: null, spentMinor: null }];
  });
}

export function CashOverview({ currency, periods, month }: Pick<OverviewCurrencyAggregates, "currency" | "periods"> & { month: string }) {
  const title = useId();
  const recent = visiblePeriods(periods, month);
  const latest = recent.at(-1) ?? { receivedMinor: null, spentMinor: null };
  const format = (value: string | null) => value === null ? "Нет данных" : money(value, currency);
  const maximum = recent.flatMap(row => series.map(({ key }) => BigInt(row[key] ?? "0")))
    .reduce((max, value) => value > max ? value : max, 0n);
  const step = 10n ** BigInt(Math.max(0, maximum.toString().length - 1));
  const span = ((maximum + 4n * step - 1n) / (4n * step) || 1n) * 4n * step;
  const difference = latest.receivedMinor === null || latest.spentMinor === null
    ? null : (BigInt(latest.receivedMinor) - BigInt(latest.spentMinor)).toString();

  return <>
    <section className="ledger-cash-totals" aria-label={`Подтверждённые итоги месяца · ${currency}`}>
      <dl>
        <div><dt>Поступления</dt><dd data-tone="success">{format(latest.receivedMinor)}</dd></div>
        <div><dt>Расходы</dt><dd data-tone="warning">{format(latest.spentMinor)}</dd></div>
        <div><dt>Разница</dt><dd data-tone={difference === null ? undefined : BigInt(difference) < 0n ? "warning" : "success"}>
          {format(difference)}
        </dd></div>
      </dl>
    </section>
    <section className="ledger-chart ledger-cash-chart" aria-labelledby={title}>
      <div>
        <h2 id={title}>Поступления и расходы · {currency}</h2>
        <p>Подтверждённые операции за три месяца</p>
      </div>
      {maximum > 0n ? <div className="ledger-cash-plot" aria-hidden="true">
        <div className="ledger-cash-axis">{[4n, 3n, 2n, 1n, 0n].map(tick =>
          <span key={String(tick)}>{money((span * tick / 4n).toString(), currency)}</span>)}</div>
        <div className="ledger-cash-columns">{recent.map(row =>
          <div className="ledger-cash-group" key={row.id}>
            {series.map(({ key, id }) => {
              const value = row[key];
              const height = Number(BigInt(value ?? "0") * 10_000n / span) / 100;
              return <div key={id} className="ledger-cash-bar" data-ledger-series={id}
                style={{ "--cash-height": `${Math.max(height, 0)}%` } as CSSProperties}>
                {value !== null && <span>{format(value)}</span>}
              </div>;
            })}
            <span className="ledger-cash-month">{cashMonthLabel(row.id)}</span>
          </div>)}</div>
      </div> : <p className="ledger-cash-empty">Нет подтверждённых данных за период.</p>}
      <div className="ledger-cash-legend" aria-hidden="true">
        {series.map(({ id, label }) => <span key={id}><i data-ledger-series={id} />{label}</span>)}
      </div>
      <details>
        <summary>Данные таблицей</summary>
        <div className="ledger-chart-table" tabIndex={0} role="region" aria-label={`Данные графика · ${currency}`}>
          <table aria-labelledby={title}>
            <thead><tr><th scope="col">Месяц</th>{series.map(entry => <th key={entry.id} scope="col">{entry.label}</th>)}</tr></thead>
            <tbody>{recent.map(row => <tr key={row.id}>
              <th scope="row">{cashMonthLabel(row.id)}</th>
              {series.map(({ key, id }) => <td key={id}>{format(row[key])}</td>)}
            </tr>)}</tbody>
          </table>
        </div>
      </details>
    </section>
  </>;
}
