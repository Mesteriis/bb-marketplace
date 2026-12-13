// «С прошлого визита» (docs/specs/2026-12-13-ui-since-visit-design.md): the card above the figures of «Обзор» — a row a
// change, each leading to where the figure lives, and «Скрыть». Drawn only when something moved. State-free.
import { Button } from "../kit/button.tsx";
import type { VisitRow, VisitTarget } from "./model.ts";
import "./visit.css";

export function SinceVisit({ when, rows, onOpen, onHide }: {
  /** When the last visit ended, in the owner's words («вчера в 18:20»). */
  when: string; rows: readonly VisitRow[];
  onOpen(target: VisitTarget): void; onHide(): void;
}) {
  if (!rows.length) return null;
  return <section className="ledger-since" aria-label="С прошлого визита">
    <header className="ledger-since-head">
      <div><h2>С прошлого визита</h2><p className="ledger-since-muted">Прошлый визит — {when}</p></div>
      <Button rank="quiet" onClick={event => {
        // The card goes with its button: the focus stays on the summary, not lost to the page.
        event.currentTarget.closest<HTMLElement>(".ledger-summary")?.focus({ preventScroll: true });
        onHide();
      }}>Скрыть</Button>
    </header>
    <ul className="ledger-since-rows">{rows.map(row => <li key={row.key} data-tone={row.tone}>
      <button type="button" className="ledger-text-link" onClick={() => onOpen(row.target)}>{row.label}</button>
      <strong className="ledger-since-value">{row.value}</strong>
      <span className="ledger-since-muted">{row.note}</span>
    </li>)}</ul>
  </section>;
}
