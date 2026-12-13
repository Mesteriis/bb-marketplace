// «Перейти» (docs/specs/2026-12-13-ui-goto-design.md): a modal search over the sections, the actions, the clients and
// the contracts. A combobox with its list: the arrows move, Enter opens, Escape closes; the focus goes back where it was.
import { useEffect, useId, useRef, useState } from "react";
import { matchGoto, type GotoItem } from "./model.ts";
import "./goto.css";

export function GotoDialog({ items, onChoose, onClose }: {
  items: readonly GotoItem[];
  onChoose(item: GotoItem): void;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId(), titleId = useId();
  const found = matchGoto(items, query);
  const current = found[Math.min(active, found.length - 1)];
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element?.showModal();
    return () => {
      element?.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  // The active row stays in view as the arrows move it.
  useEffect(() => { document.getElementById(`${listId}-${String(active)}`)?.scrollIntoView({ block: "nearest" }); }, [active, listId]);
  const choose = (item: GotoItem | undefined) => { if (item) onChoose(item); };
  return <dialog ref={dialog} className="ledger-dialog ledger-goto" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <h2 id={titleId} className="ledger-goto-title">Перейти</h2>
    <input className="ledger-goto-input" type="text" autoFocus role="combobox" aria-expanded={found.length > 0} aria-controls={listId}
      aria-autocomplete="list" aria-activedescendant={current ? `${listId}-${String(found.indexOf(current))}` : undefined}
      aria-label="Раздел, действие, клиент или договор" placeholder="Раздел, действие, клиент или договор" value={query}
      onChange={event => { setQuery(event.target.value); setActive(0); }}
      onKeyDown={event => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          if (found.length) setActive(index => (index + (event.key === "ArrowDown" ? 1 : found.length - 1)) % found.length);
        } else if (event.key === "Enter") {
          event.preventDefault();
          choose(current);
        }
      }} />
    {found.length ? <ul id={listId} role="listbox" aria-label="Найдено" className="ledger-goto-list">
      {found.map((item, index) => <li key={`${item.kind}:${item.id}`} id={`${listId}-${String(index)}`} role="option" aria-selected={item === current}
        onMouseMove={() => setActive(index)} onClick={() => choose(item)}>
        <span className="ledger-goto-name">{item.title}</span><span className="ledger-goto-hint">{item.hint}</span>
      </li>)}
    </ul> : <p role="status" className="ledger-goto-empty">Ничего не найдено.</p>}
    <p className="ledger-goto-keys" aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd> выбрать · <kbd>Enter</kbd> открыть · <kbd>Esc</kbd> закрыть</p>
  </dialog>;
}
