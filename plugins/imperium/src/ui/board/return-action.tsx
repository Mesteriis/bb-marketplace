// T1552: «Вернуть на доработку» — окно замечания для меню карточки и кнопка для панели задачи. Замечание уходит в
// поручение новой попытки, поэтому пустое не отправляется.
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { StepDraft, StepTarget } from "../s1/step-table.ts";
import { boardT, type BoardTranslator } from "./card.tsx";
import { DialogFrame } from "./dialog.tsx";

/** Предел сервера (`review.reject`). */
const LIMIT = 4000;

export const rejectDraft = (target: StepTarget, note?: string, attempt?: string): StepDraft =>
  ({ name: "review.reject", scope: { task: target.id }, expectedRev: target.rev, payload: { ...(note === undefined ? {} : { comment: note }), ...(attempt === undefined ? {} : { attempt_id: attempt }) } });

export function ReturnWindow({ t, taskId, onSend, onClose }: {
  readonly t: BoardTranslator;
  readonly taskId: string;
  readonly onSend: (note: string) => void;
  readonly onClose: () => void;
}) {
  const [note, setNote] = useState("");
  const ready = note.trim() !== "";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) onSend(note.trim());
  };
  return (
    <DialogFrame title={t("board.return.title", { id: taskId })} onClose={onClose}>
      <form onSubmit={submit}>
        <label data-part="field">
          {t("board.return.note")}
          <textarea name="note" rows={4} maxLength={LIMIT} value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
        <div data-part="actions">
          <button type="button" data-part="cancel" onClick={onClose}>{t("common.cancel")}</button>
          {/* aria-disabled, not disabled: a disabled button would drop the focus. */}
          <button type="submit" aria-disabled={!ready}>{t("board.return.submit")}</button>
        </div>
      </form>
    </DialogFrame>
  );
}

/** Кнопка под «Принять»: окно замечания и передача текста тому, кто шлёт команду. */
export function ReturnToWork({ taskId, busy, onSend, tabIndex, t = boardT }: {
  readonly taskId: string;
  readonly busy: boolean;
  readonly onSend: (note: string) => void;
  readonly tabIndex?: number | undefined;
  readonly t?: BoardTranslator;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);
  useEffect(() => {
    if (open || !returning.current) return;
    returning.current = false;
    button.current?.focus();
  }, [open]);
  const close = () => {
    returning.current = true;
    setOpen(false);
  };
  return (
    <div data-part="return">
      <button ref={button} type="button" tabIndex={tabIndex} aria-disabled={busy} onClick={() => { if (!busy) setOpen(true); }}>{t("board.return.open")}</button>
      {open ? <ReturnWindow t={t} taskId={taskId} onClose={close} onSend={(note) => { close(); onSend(note); }} /> : null}
    </div>
  );
}
