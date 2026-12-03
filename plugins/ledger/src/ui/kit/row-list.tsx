import type { ReactNode } from "react";
import "./row-list.css";

export interface RowItem {
  id: string;
  title: ReactNode;
  detail?: ReactNode;
  meta?: ReactNode;
  /** The row the screen shows now, e.g. the opened client. */
  current?: boolean;
  /** A link-like row action, not a full-width button. */
  action?: { label: string; onClick(): void; disabled?: boolean; accessibleName?: string };
}

/** Rows with a title column, a value column and a small action at the end. */
export function RowList({ label, items }: { label?: string; items: readonly RowItem[] }) {
  return <ul className="ledger-row-list" aria-label={label}>
    {items.map(item => <li key={item.id} className="ledger-row" aria-current={item.current || undefined}>
      <div className="ledger-row-main">
        <span className="ledger-row-title">{item.title}</span>
        {item.detail && <small className="ledger-row-detail">{item.detail}</small>}
      </div>
      {/* An empty value cell keeps a row's action in the same column as its neighbours'. */}
      {(item.meta || item.action) && <div className="ledger-row-meta">{item.meta}</div>}
      {item.action && <button type="button" className="ledger-row-action" disabled={item.action.disabled}
        aria-label={item.action.accessibleName} onClick={item.action.onClick}>{item.action.label}</button>}
    </li>)}
  </ul>;
}
