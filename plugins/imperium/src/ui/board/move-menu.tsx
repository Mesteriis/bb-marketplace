// The menu of a card (P4-05): assign, edit. A button on the card opens it, and so does the key M.
import { useEffect, useId, useRef, type FocusEvent, type KeyboardEvent, type MouseEvent } from "react";
import type { BoardTranslator } from "./card.tsx";

export interface MenuItem {
  readonly id: string;
  readonly label: string;
  readonly run: () => void;
}

const STEPS: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 };

/** Up and down go round the items. */
function stepThrough(menu: HTMLElement, key: string): boolean {
  const step = STEPS[key];
  if (step === undefined) return false;
  const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  const at = items.indexOf(document.activeElement as HTMLElement);
  items[(at + step + items.length) % items.length]?.focus();
  return true;
}

/** A press of the mouse must not take the focus away: some browsers would close the menu before the click. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

export function CardMenu({ t, title, tabbable, open, disabled, others, onToggle, onClose, takeFocus, onFocused }: {
  readonly t: BoardTranslator;
  readonly title: string;
  readonly tabbable: boolean;
  readonly open: boolean;
  readonly disabled: boolean;
  readonly others: readonly MenuItem[];
  readonly onToggle: () => void;
  /** `back`: the focus returns to the card. */
  readonly onClose: (back: boolean) => void;
  /** A window opened from this menu has closed: its button takes the focus back. */
  readonly takeFocus: boolean;
  readonly onFocused: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const group = useId();
  const label = t("board.menu.open", { title });
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open]);
  useEffect(() => {
    if (!takeFocus) return;
    button.current?.focus();
    onFocused();
  }, [takeFocus]);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") onClose(true);
    else if (!stepThrough(menu.current!, event.key)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const onBlur = (event: FocusEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget)) onClose(false);
  };
  const item = ({ id, label: text, run }: MenuItem) => (
    <button key={id} type="button" role="menuitem" tabIndex={-1} onMouseDown={keepFocus} onClick={run}>{text}</button>
  );
  return (
    // The card opens its task on a click; nothing in the menu is such a click.
    <div data-part="menu-host" onClick={(event) => event.stopPropagation()} onBlur={onBlur}>
      <button ref={button} type="button" data-part="menu-button" aria-haspopup="menu" aria-expanded={open} aria-disabled={disabled} aria-label={label}
        tabIndex={tabbable ? 0 : -1} onMouseDown={keepFocus} onClick={onToggle}>⋯</button>
      {!open ? null : (
        <div ref={menu} role="menu" aria-label={label} onKeyDown={onKeyDown}>
          {others.map(item)}
        </div>
      )}
    </div>
  );
}
