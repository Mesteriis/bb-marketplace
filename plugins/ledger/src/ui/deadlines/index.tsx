// «Сроки» (docs/specs/2026-12-13-ui-deadlines-design.md): the next thirty days by day, overdue first; a row leads to
// where it is handled. A source that failed to read says so and hides nothing else. State-free.
import { Button } from "../kit/button.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Notice } from "../kit/notice.tsx";
import { horizonDays, type DeadlineDay, type DeadlineRow } from "./model.ts";
import "./deadlines.css";

export function Deadlines({ days, loading, failed, note, open, retry }: {
  /** What the list leaves out for this session (the contracts' notices without the registry right). */
  note?: string;
  days: readonly DeadlineDay[];
  /** A source is still being read: the list may grow. */
  loading: boolean;
  /** The sources that could not be read, with why. */
  failed: readonly string[];
  open(row: DeadlineRow): void;
  retry(): void;
}) {
  return <div className="ledger-deadlines">
    <p className="ledger-deadlines-muted">Авансы 130, списания подписок, уведомления по договорам и даты радара на {horizonDays} дней вперёд. Суммы — каждая в своей валюте.</p>
    {failed.length > 0 && <div className="ledger-deadlines-problem">
      <Notice tone="error">Не прочитано: {failed.join("; ")}</Notice>
      <div><Button rank="secondary" onClick={retry}>Повторить</Button></div>
    </div>}
    {loading && <p role="status" className="ledger-deadlines-muted">Загрузка сроков…</p>}
    {note && <p className="ledger-deadlines-muted">{note}</p>}
    {!loading && !days.length && !failed.length && <EmptyState>В ближайшие {horizonDays} дней сроков нет.</EmptyState>}
    {days.map(day => <section key={day.day} className="ledger-deadlines-day" aria-label={day.title} data-past={day.day === "past" || undefined}>
      <h3>{day.title}</h3>
      <ul>{day.rows.map(row => <li key={row.key} data-kind={row.kind} data-tone={row.tone}>
        <button type="button" className="ledger-deadlines-row" onClick={() => open(row)}>
          <span className="ledger-deadlines-text"><strong>{row.title}</strong><span className="ledger-deadlines-muted">{row.detail}</span></span>
          {row.value && <span className="ledger-deadlines-value">{row.value}</span>}
          <span className="ledger-deadlines-chevron" aria-hidden="true">›</span>
        </button>
      </li>)}</ul>
    </section>)}
  </div>;
}
