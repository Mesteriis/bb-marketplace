import { useEffect, useRef, useState } from "react";
export function Editor({
  initial = "",
  projectId,
  save,
  close,
  editing = false,
}: {
  initial?: string;
  projectId?: string | null;
  editing?: boolean;
  save: (text: string, projectId?: string) => Promise<void>;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState(initial);
  const [linked, setLinked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label={editing ? "Изменить заметку" : "Добавить заметку"}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      className="m-auto w-[min(28rem,94vw)] rounded-xl border border-border bg-background p-5 text-foreground backdrop:bg-black/40"
    >
      <form
        className="grid gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || !text.trim()) return;
          setBusy(true);
          try {
            await save(text, linked ? (projectId ?? undefined) : undefined);
            close();
          } catch (err) {
            setError(String(err));
            setBusy(false);
          }
        }}
      >
        <label className="grid gap-2">
          {editing ? "Изменить заметку" : "Добавить заметку"}
          <input
            className="rounded border border-border bg-background p-2"
            autoFocus
            value={text}
            maxLength={4000}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        {projectId && (
          <label>
            <input
              type="checkbox"
              checked={linked}
              onChange={(e) => setLinked(e.target.checked)}
            />{" "}
            В этот проект
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="flex justify-end gap-4">
          <button type="button" disabled={busy} onClick={close}>
            Отмена
          </button>
          <button disabled={busy || !text.trim()}>Сохранить</button>
        </div>
      </form>
    </dialog>
  );
}
