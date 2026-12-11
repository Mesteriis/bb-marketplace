// The wide dashboard's right column for a table whose rows unfold
// (docs/specs/2026-12-11-ui-wide-dashboard-design.md, S3, W6 and W7): on a wide screen the opened row's form or
// explanation stands in a 460 px column beside the table and the table does not unfold; on a narrow one the row unfolds
// in place, as before. A screen opts in by standing its table inside `DetailColumn`; `DataTable` finds the column by
// itself. The page's neighbours (S4) may stand in the same column, under the opened row.
// What an opened row shows is drawn once, so the script places it: the screen's own width is measured, and while a row
// is open its place is kept — a pane resized across the border does not throw a half-filled form away.
// No portal (the plugin has no `react-dom` of its own): the row hands its content to the column, which draws it. The
// content therefore reads the contexts above the column, not those between the column and the table.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useOwnWide } from "../shell/pane-width.ts";
import "./detail-column.css";

interface Card { title?: string; content: ReactNode }
interface Slot {
  /** The opened rows are drawn in the column, not under their rows. */
  wide: boolean;
  /** An opened row says it is there, and that it is gone: while one is, the place does not change. */
  opened(delta: 1 | -1): void;
  /** The row's content as of its last render; `null` takes it away. */
  show(id: string, card: Card | null): void;
}
const DetailSlot = createContext<Slot | null>(null);

export function DetailColumn({ label, hint, near, children }: {
  /** The column's name for assistive technology: «Выбранная операция». */
  label: string;
  /** What the empty column says: how a row is opened. */
  hint: string;
  /** The page's neighbours in a short form: under the opened row on a wide screen, under the table on a narrow one. */
  near?: ReactNode;
  children: ReactNode;
}) {
  const [root, measured] = useOwnWide();
  const [open, setOpen] = useState(0);
  const [cards, setCards] = useState<ReadonlyMap<string, Card>>(new Map());
  const placed = useRef(measured);
  if (open === 0) placed.current = measured;
  const wide = placed.current;
  const opened = useCallback((delta: 1 | -1) => setOpen(count => count + delta), []);
  const show = useCallback((id: string, card: Card | null) => setCards(current => {
    const next = new Map(current);
    if (card === null) next.delete(id);
    else next.set(id, card);
    return next;
  }), []);
  // The same value until the place changes: the column's own renders do not start the table's again.
  const slot = useMemo(() => ({ wide, opened, show }), [wide, opened, show]);

  // The keyboard (review of W6). A row opened from the keyboard takes the focus to its card, so Tab goes on into the
  // form instead of through the rest of the table; a pointer leaves the focus where it was. Escape in a card, and a card
  // closed with the focus in it, give the focus back to the control that opened it.
  const column = useRef<HTMLElement>(null);
  const openers = useRef(new Map<string, HTMLElement>());
  const ids = [...cards.keys()].join("\n");
  useEffect(() => {
    const shown = new Set(ids ? ids.split("\n") : []);
    for (const [id, opener] of openers.current) {
      if (shown.has(id)) continue;
      openers.current.delete(id);
      if (opener.isConnected && (document.activeElement === document.body || column.current?.contains(document.activeElement))) opener.focus();
    }
    for (const id of shown) {
      if (openers.current.has(id)) continue;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || active === document.body || column.current?.contains(active)) continue;
      openers.current.set(id, active);
      if (active.matches(":focus-visible")) column.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`)?.focus();
    }
  }, [ids]);
  const back = (id: string) => (event: KeyboardEvent) => {
    // A dialog opened from the card keeps its Escape (review of W7): the key is never taken away, only followed.
    if (event.key !== "Escape" || event.defaultPrevented || (event.target as Element).closest("dialog")) return;
    const opener = openers.current.get(id);
    if (opener?.isConnected) opener.focus();
  };
  const last = [...cards.values()].at(-1);
  return <div className="ledger-detail-frame" ref={root} data-wide={wide || undefined} data-kept={(wide && !measured) || undefined}>
    <div className="ledger-detail-centre"><DetailSlot.Provider value={slot}>{children}</DetailSlot.Provider></div>
    {(wide || near) && <div className="ledger-detail-side">
      {wide && <aside className="ledger-detail-column" aria-label={label} ref={column}>
        {/* Opening a row changes this column, not the place of the focus: it is said aloud, without the card's text. */}
        <p className="ledger-visually-hidden" role="status">{last ? `${last.title ?? label}: открыто в колонке справа от таблицы.` : ""}</p>
        {[...cards].map(([id, card]) => <section key={id} className="ledger-detail-card" data-card={id} tabIndex={-1}
          aria-label={card.title ?? label} onKeyDown={back(id)}>
          {/* Whose card it is: the row is far from it on a wide screen. */}
          {card.title && <h3 className="ledger-detail-title">{card.title}</h3>}
          {card.content}
        </section>)}
        {cards.size === 0 && <p className="ledger-detail-hint">{hint}</p>}
      </aside>}
      {near && <aside className="ledger-detail-near" aria-label="Соседние разделы">{near}</aside>}
    </div>}
  </div>;
}

/** An opened row's content: a card in the column of the `DetailColumn` around the table, or `inline` where there is none. */
export function RowDetail({ id, title, children, inline }: {
  id: string;
  /** Whose content it is, for the card's name and the announcement: «25.11.2026 · Nómina». */
  title?: string;
  children: ReactNode; inline(content: ReactNode): ReactNode;
}) {
  const slot = useContext(DetailSlot);
  const opened = slot?.opened;
  const show = slot?.wide ? slot.show : undefined;
  useEffect(() => {
    opened?.(1);
    return () => opened?.(-1);
  }, [opened]);
  // Every render hands over the content as it is now; the row leaving takes it away.
  useEffect(() => show?.(id, { title, content: children }));
  useEffect(() => () => show?.(id, null), [show, id]);
  return show ? null : <>{inline(children)}</>;
}
