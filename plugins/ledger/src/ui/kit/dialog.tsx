import { useEffect, useId, useRef, type ReactNode } from "react";
import { Button } from "./button.tsx";
import "./dialog.css";

const focusable = "input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex=\"-1\"])";

/**
 * A modal question with one confirming action. Escape and «Отмена» close it unless the action is running; the
 * confirming button names the consequence, and `danger` marks an irreversible one.
 */
export function ConfirmDialog({ title, children, confirm, busy, danger, canConfirm = true, onConfirm, onCancel }: {
  title: string;
  children?: ReactNode;
  confirm: string;
  busy?: boolean;
  danger?: boolean;
  canConfirm?: boolean;
  onConfirm(): void;
  onCancel(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // Focus returns where it was before the dialog opened, e.g. to the button that opened it.
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element?.showModal();
    // The browser gives the first focusable element the focus (a field first, else «Отмена»). A scrolling region of the
    // content (`data-dialog-scroll`) is focusable for the keyboard but never takes the first focus: the next element does.
    if (element && document.activeElement instanceof HTMLElement && document.activeElement.matches("[data-dialog-scroll]")) {
      const next = [...element.querySelectorAll<HTMLElement>(focusable)].find(item => !item.matches("[data-dialog-scroll]"));
      next?.focus();
    }
    return () => {
      element?.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  return <dialog ref={dialog} className="ledger-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!busy) onCancel(); }}>
    <h2 id={titleId}>{title}</h2>
    {children}
    <div className="ledger-dialog-actions">
      <Button rank="quiet" autoFocus disabled={busy} onClick={onCancel}>Отмена</Button>
      <Button rank="primary" data-danger={danger || undefined} disabled={busy || !canConfirm} onClick={onConfirm}>{confirm}</Button>
    </div>
  </dialog>;
}
