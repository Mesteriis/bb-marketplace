// Where the focus goes when the list is redrawn under it.
import { useLayoutEffect, useRef, type FocusEvent } from "react";

/** Keeps the focus in the list: on the control asked for, or on the current row when the focused one disappears. */
export function useFocusKeeper() {
  const root = useRef<HTMLDivElement>(null);
  const wanted = useRef<string | null>(null);
  const last = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const box = root.current!;
    const lost = last.current !== null && !last.current.isConnected && document.activeElement === document.body;
    if (wanted.current === null && !lost) return;
    const asked = Array.from(box.querySelectorAll<HTMLElement>("[data-focus]")).find((el) => el.dataset["focus"] === wanted.current);
    // Nothing to land on while the dialog covers the list: the request waits.
    const target = asked ?? box.querySelector<HTMLElement>('[role="row"][tabindex="0"]') ?? box.querySelector<HTMLElement>('[data-focus="bind"]');
    if (target === null) return;
    wanted.current = null;
    target.focus();
  });
  const onFocus = (event: FocusEvent) => { last.current = event.target; };
  const onBlur = (event: FocusEvent) => {
    const left = event.target;
    // A removed element stays remembered; one the user walked away from is forgotten.
    queueMicrotask(() => {
      if (left.isConnected && document.activeElement !== left && last.current === left) last.current = null;
    });
  };
  return { root, onFocus, onBlur, want: (key: string) => { wanted.current = key; } };
}
