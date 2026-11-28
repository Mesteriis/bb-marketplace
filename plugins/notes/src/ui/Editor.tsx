import { useEffect, useRef, useState } from "react";
import type { Project } from "../core/contracts";
export function Editor({
  initial = "",
  projectId,
  initialProject = null,
  projects,
  projectError,
  save,
  close,
  editing = false,
}: {
  projects: Project[];
  projectError: string;
  initialProject?: string | null;
  initial?: string;
  projectId?: string | null;
  editing?: boolean;
  save: (text: string, projectId?: string) => Promise<void>;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState(initial);
  const [selected, setSelected] = useState(initialProject ?? "");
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
            await save(text, selected || undefined);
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
        <label className="grid gap-2">
          Проект
          <select
            className="rounded border border-border bg-background p-2"
            value={selected}
            disabled={busy}
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">Без проекта</option>
            {selected && !projects.some((p) => p.id === selected) && (
              <option value={selected}>{selected}</option>
            )}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {projectError && <p role="alert">{projectError}</p>}
        {projectId && (
          <label>
            <input
              type="checkbox"
              disabled={busy}
              checked={selected === projectId}
              onChange={(e) => setSelected(e.target.checked ? projectId : "")}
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
