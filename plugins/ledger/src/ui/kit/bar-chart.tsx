import { useId, type CSSProperties } from "react";
import "./bar-chart.css";

export interface BarSeries { id: string; label: string }
export interface BarGroup {
  id: string;
  label: string;
  /** Shown only where the chart is wide; the text table always lists it. */
  wide?: boolean;
  /** `label` goes to the text table; `short`, when given, is drawn on the bar. */
  values: readonly { series: string; minor: string; label: string; short?: string }[];
}

/** A rounded axis top: 4 even steps of 1, 2 or 5 times a power of ten. */
function axisTop(maximum: bigint) {
  if (maximum <= 0n) return 0n;
  const quarter = (maximum + 3n) / 4n;
  let power = 1n;
  while (power * 10n <= quarter) power *= 10n;
  const step = [1n, 2n, 5n, 10n].map(factor => factor * power).find(value => value >= quarter) ?? power * 10n;
  return step * 4n;
}

/**
 * Grouped bars with value labels, an axis and a legend, drawn with CSS. The drawing is hidden from screen
 * readers; a table with the same figures stands in for it.
 */
export function BarChart({ title, caption, series, groups, tick, empty, rowTitle = "Месяц" }: {
  title: string; caption?: string; series: readonly BarSeries[]; groups: readonly BarGroup[];
  /** The heading of the text table's first column. */
  rowTitle?: string;
  /** Axis label for a value in minor units. */
  tick(minor: string): string;
  /** One line shown instead of the bars when every value is zero. */
  empty: string;
}) {
  const heading = useId();
  const top = axisTop(groups.flatMap(group => group.values.map(value => BigInt(value.minor))).reduce((max, value) => value > max ? value : max, 0n));
  return <figure className="ledger-bar-chart" aria-labelledby={heading}>
    <figcaption><h2 id={heading}>{title}</h2>{caption && <p>{caption}</p>}</figcaption>
    {top === 0n ? <p className="ledger-bar-empty">{empty}</p> : <div className="ledger-bar-plot" aria-hidden="true">
      <div className="ledger-bar-axis">{[4n, 3n, 2n, 1n, 0n].map(step => <span key={String(step)}>{tick((top * step / 4n).toString())}</span>)}</div>
      <div className="ledger-bar-groups">{groups.map(group => <div key={group.id} className="ledger-bar-group" data-wide={group.wide || undefined}>
        <div className="ledger-bar-columns">{group.values.map(value => <div key={value.series} className="ledger-bar" data-series={value.series}
          style={{ "--bar-height": `${Number(BigInt(value.minor) * 10_000n / top) / 100}%` } as CSSProperties}>
          {BigInt(value.minor) !== 0n && <span>{value.short ?? value.label}</span>}
        </div>)}</div>
        <span className="ledger-bar-label">{group.label}</span>
      </div>)}</div>
    </div>}
    <ul className="ledger-bar-legend" aria-hidden="true">{series.map(entry => <li key={entry.id}><i data-series={entry.id} />{entry.label}</li>)}</ul>
    <table className="ledger-bar-table" aria-labelledby={heading}>
      <thead><tr><th scope="col">{rowTitle}</th>{series.map(entry => <th key={entry.id} scope="col">{entry.label}</th>)}</tr></thead>
      <tbody>{groups.map(group => <tr key={group.id}>
        <th scope="row">{group.label}</th>
        {series.map(entry => <td key={entry.id}>{group.values.find(value => value.series === entry.id)?.label ?? ""}</td>)}
      </tr>)}</tbody>
    </table>
  </figure>;
}
