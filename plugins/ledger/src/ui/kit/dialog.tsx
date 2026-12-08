import { useEffect, useId, useRef, type ReactNode } from "react";
import { Button } from "./button.tsx";
import "./dialog.css";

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
    // «Отмена» first, whatever comes before it (a scrolling region of the content is focusable too): showModal would take that.
    element?.querySelector<HTMLButtonElement>(".ledger-dialog-actions button")?.focus();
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
