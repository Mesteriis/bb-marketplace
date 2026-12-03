import "./metrics.css";

export interface MetricItem { id: string; label: string; value: string; tone?: "success" | "warning" | "error"; note?: string }

/** Up to four figures in one card: a label over a value coloured by its tone. */
export function Metrics({ label, items }: { label: string; items: readonly MetricItem[] }) {
  return <section className="ledger-metrics" aria-label={label}>
    <dl>{items.map(item => <div key={item.id} className="ledger-metric">
      <dt>{item.label}</dt>
      <dd data-tone={item.tone}>{item.value}</dd>
      {item.note && <dd className="ledger-metric-note">{item.note}</dd>}
    </div>)}</dl>
  </section>;
}
