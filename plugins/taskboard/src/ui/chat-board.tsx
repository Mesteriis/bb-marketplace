import { useEffect, useState } from "react";
import type { Task } from "../core/index.ts";
import type { TaskboardApi } from "./api.ts";

type Reader = Pick<TaskboardApi, "listTasks">;

export function ChatBoard({ boardId, api }: { boardId: string; api: Reader }) {
  const [open, setOpen] = useState(false);
  return <section className="min-w-0 rounded-lg border border-border bg-card text-sm">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3 py-2 text-left font-medium">
      <span aria-hidden="true">{open ? "▾" : "▸"}</span>Taskboard
    </button>
    {open && <BoardContents key={boardId} boardId={boardId} api={api} />}
  </section>;
}

function BoardContents({ boardId, api }: { boardId: string; api: Reader }) {
  const [board, setBoard] = useState<Awaited<ReturnType<Reader["listTasks"]>>>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<Task>();
  useEffect(() => {
    let active = true;
    setError(false);
    api.listTasks(boardId).then(data => {
      if (active) setBoard(data);
    }, () => { if (active) setError(true); });
    return () => { active = false; };
  }, [api, boardId, attempt]);

  if (error) return <div role="alert" className="p-3">Не удалось загрузить задачи. <button onClick={() => setAttempt(attempt + 1)}>Повторить</button></div>;
  if (!board) return <p role="status" className="p-3">Загрузка доски…</p>;
  if (selected) return <article className="grid gap-2 border-t p-3">
    <button type="button" className="justify-self-start underline" onClick={() => setSelected(undefined)}>К доске</button>
    <h3 className="font-medium">{selected.originKey} {selected.title}</h3>
    <p>{board.columns.find(column => column.id === selected.status)?.name}</p>
    <p className="max-h-64 overflow-auto whitespace-pre-wrap break-words">{selected.description || "Без описания"}</p>
    {selected.originUrl && /^https?:\/\//i.test(selected.originUrl) && <a href={selected.originUrl} target="_blank" rel="noopener noreferrer" className="underline">Открыть в Jira</a>}
  </article>;
  const tasks = board.tasks.filter(task => task.inScope !== false);
  if (!tasks.length) return <p className="p-3">На доске пока нет задач.</p>;
  return <div aria-label="Колонки доски" className="flex max-w-full gap-2 overflow-x-auto border-t p-2">
    {board.columns.map(column => {
      const items = tasks.filter(task => task.status === column.id);
      return <section key={column.id} className="w-52 shrink-0 rounded-md bg-muted/40 p-2">
        <h3 className="mb-2 text-xs font-medium">{column.name} · {items.length}</h3>
        <div className="grid max-h-64 gap-1 overflow-y-auto">
          {items.map(task => <button type="button" key={task.id} onClick={() => setSelected(task)} className="rounded border border-border bg-card p-2 text-left hover:bg-muted">{task.title}</button>)}
        </div>
      </section>;
    })}
  </div>;
}
