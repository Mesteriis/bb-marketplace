// The wide dashboard's right column for a table whose rows unfold
// (docs/specs/2026-12-11-ui-wide-dashboard-design.md, S3 and W6): on a wide screen the opened row's form or explanation
// stands in a 460 px column beside the table and the table does not unfold; on a narrow one the row unfolds in place,
// as before. A screen opts in by standing its table inside `DetailColumn`; `DataTable` finds the column by itself.
// What an opened row shows is drawn once, so the script places it: the screen's own width is measured, and while a row
// is open its place is kept — a pane resized across the border does not throw a half-filled form away.
// No portal (the plugin has no `react-dom` of its own): the row hands its content to the column, which draws it. The
// content therefore reads the contexts above the column, not those between the column and the table.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useOwnWide } from "../shell/pane-width.ts";
import "./detail-column.css";

interface Slot {
  /** The opened rows are drawn in the column, not under their rows. */
  wide: boolean;
  /** An opened row says it is there, and that it is gone: while one is, the place does not change. */
  opened(delta: 1 | -1): void;
  /** The row's content as of its last render; `null` takes it away. */
  show(id: string, content: ReactNode | null): void;
}
const DetailSlot = createContext<Slot | null>(null);

export function DetailColumn({ label, hint, children }: {
  /** The column's name for assistive technology: «Выбранная операция». */
  label: string;
  /** What the empty column says: how a row is opened. */
  hint: string;
  children: ReactNode;
}) {
  const [root, measured] = useOwnWide();
  const [open, setOpen] = useState(0);
  const [cards, setCards] = useState<ReadonlyMap<string, ReactNode>>(new Map());
  const placed = useRef(measured);
  if (open === 0) placed.current = measured;
  const wide = placed.current;
  const opened = useCallback((delta: 1 | -1) => setOpen(count => count + delta), []);
  const show = useCallback((id: string, content: ReactNode | null) => setCards(current => {
    const next = new Map(current);
    if (content === null) next.delete(id);
    else next.set(id, content);
    return next;
  }), []);
  // The same value until the place changes: the column's own renders do not start the table's again.
  const slot = useMemo(() => ({ wide, opened, show }), [wide, opened, show]);
  return <div className="ledger-detail-frame" ref={root} data-wide={wide || undefined} data-kept={(wide && !measured) || undefined}>
    <div className="ledger-detail-centre"><DetailSlot.Provider value={slot}>{children}</DetailSlot.Provider></div>
    {wide && <aside className="ledger-detail-column" aria-label={label}>
      {/* Opening a row changes this column, not the place of the focus: it is said aloud, once, without the card's text. */}
      <p className="ledger-visually-hidden" role="status">{cards.size > 0 ? `${label}: открыто в колонке справа от таблицы.` : ""}</p>
      {[...cards].map(([id, content]) => <div key={id} className="ledger-detail-card">{content}</div>)}
      {cards.size === 0 && <p className="ledger-detail-hint">{hint}</p>}
    </aside>}
  </div>;
}

/** An opened row's content: a card in the column of the `DetailColumn` around the table, or `inline` where there is none. */
export function RowDetail({ id, children, inline }: { id: string; children: ReactNode; inline(content: ReactNode): ReactNode }) {
  const slot = useContext(DetailSlot);
  const opened = slot?.opened;
  const show = slot?.wide ? slot.show : undefined;
  useEffect(() => {
    opened?.(1);
    return () => opened?.(-1);
  }, [opened]);
  // Every render hands over the content as it is now; the row leaving takes it away.
  useEffect(() => show?.(id, children));
  useEffect(() => () => show?.(id, null), [show, id]);
  return show ? null : <>{inline(children)}</>;
}
