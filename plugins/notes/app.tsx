import "./workspace.css";
import { MaterialPanel } from "./src/adapters/bb/material-panel";
import { projectInput } from "./src/adapters/bb/project-input";
import { useCallback, useEffect, useRef, useState } from "react";
import { definePluginApp, useRpc, useRealtime } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import type { Note, Project, CountGroup } from "./src/core/contracts";
import { batchSize } from "./src/core/contracts";
import { Editor } from "./src/ui/Editor";
const openEvent = "makosh-notes:add";
function open(projectId: string | null) {
  window.dispatchEvent(new CustomEvent(openEvent, { detail: projectId }));
}
function useProjects(active: boolean) {
  const rpc = useRpc<typeof rpcContract>();
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectError, setError] = useState("");
  useEffect(() => {
    if (!active) return;
    let mounted = true;
    rpc.call("projects", {}).then(
      (rows) => {
        if (mounted) {
          setProjects(rows);
          setError("");
        }
      },
      (err) => {
        if (mounted) setError("Не удалось загрузить проекты: " + String(err));
      },
    );
    return () => {
      mounted = false;
    };
  }, [active, rpc]);
  return { projects, projectError };
}
function Overlay() {
  const rpc = useRpc<typeof rpcContract>();
  const [context, setContext] = useState<{ projectId: string | null } | null>(
    null,
  );
  const catalog = useProjects(!!context);
  useEffect(() => {
    const show = (e: Event) =>
      setContext({ projectId: (e as CustomEvent<string | null>).detail });
    window.addEventListener(openEvent, show);
    return () => window.removeEventListener(openEvent, show);
  }, []);
  return (
    context && (
      <Editor
        {...catalog}
        projectId={context.projectId}
        close={() => setContext(null)}
        save={async (text, projectId) => {
          await rpc.call("add", { text, ...projectInput(projectId) });
        }}
      />
    )
  );
}
function Page() {
  const rpc = useRpc<typeof rpcContract>();
  const [counts, setCounts] = useState<CountGroup[]>([]);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("");
  const catalog = useProjects(true);
  const [offset, setOffset] = useState(0);
  const [notes, setNotes] = useState<Note[]>([]);
  const [edit, setEdit] = useState<Note | null>(null);
  const [error, setError] = useState("");
  const seq = useRef(0);
  const projectId = scope.startsWith("proj:") ? scope.slice(5) : undefined;
  const refresh = useCallback(async () => {
    const n = ++seq.current;
    try {
      const [rows, counts] = await Promise.all([
        rpc.call("list", {
          query,
          offset,
          ...projectInput(projectId),
          ...(scope === "open" || scope === "done"
            ? { done: scope === "done" }
            : {}),
          ...(scope === "personal" ? { personal: true } : {}),
        }),
        rpc.call("counts", {}),
      ]);
      if (n === seq.current) {
        setNotes(rows);
        setCounts(counts);
        setEdit((current) => current ?? rows[0] ?? null);
        setError("");
      }
    } catch (e) {
      if (n === seq.current) setError(String(e));
    }
  }, [rpc, query, scope, projectId, offset]);
  useEffect(() => {
    void refresh();
    return () => {
      seq.current++;
    };
  }, [refresh]);
  useRealtime("notes-changed", refresh);
  const groups = [
    ["", "Все записи"],
    ["open", "Открытые"],
    ["done", "Выполненные"],
    ["personal", "Без проекта"],
  ];
  const projectGroups = catalog.projects.map((p) => ["proj:" + p.id, p.name]);
  const heading =
    [...groups, ...projectGroups].find(([key]) => key === scope)?.[1] ??
    "Заметки";
  function filters(items: string[][]) {
    return items.map(([value, label]) => (
      <button
        aria-label={label}
        aria-pressed={value === scope}
        key={value}
        onClick={() => {
          setScope(value);
          setEdit(null);
          setOffset(0);
        }}
      >
        {label}
        <small>
          {counts.reduce(
            (sum, g) =>
              sum +
              (value === "" ||
              (value === "open" && !g.done) ||
              (value === "done" && g.done) ||
              (value === "personal" && g.projectId === null) ||
              value === "proj:" + g.projectId
                ? g.count
                : 0),
            0,
          )}
        </small>
      </button>
    ));
  }
  return (
    <section className="notes-workspace">
      <nav aria-label="Списки заметок">
        {filters(groups)}
        <h2>Проекты</h2>
        {filters(projectGroups)}
      </nav>
      <main>
        <header>
          <h1>{heading}</h1>
          <button
            onClick={() =>
              setEdit({
                id: "",
                text: "",
                projectId: projectId ?? null,
                done: false,
              })
            }
          >
            Добавить заметку
          </button>
        </header>
        <div>
          <input
            aria-label="Поиск заметок"
            placeholder="Поиск заметок"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOffset(0);
            }}
          />
        </div>
        {catalog.projectError && <p role="alert">{catalog.projectError}</p>}
        {error && <p role="alert">{error}</p>}
        {!notes.length && !error && <p>Записей нет</p>}
        <ul>
          {notes.map((n) => (
            <li
              key={n.id}
              data-selected={edit?.id === n.id}
              className="flex items-start gap-3 border-b border-border py-3"
            >
              <input
                type="checkbox"
                aria-label={"Завершено: " + n.text}
                checked={n.done}
                onChange={async (e) => {
                  try {
                    const updated = await rpc.call("update", {
                      id: n.id,
                      done: e.target.checked,
                    });
                    setEdit((current) =>
                      current?.id === updated.id ? updated : current,
                    );
                  } catch (err) {
                    setError(String(err));
                  }
                }}
              />
              <button
                className={
                  "min-w-0 break-words text-left " +
                  (n.done ? "line-through" : "")
                }
                onClick={() => setEdit(n)}
              >
                {n.text}
              </button>
              <span className="ml-auto text-xs text-muted-foreground">
                {n.projectId
                  ? (catalog.projects.find((p) => p.id === n.projectId)?.name ??
                    n.projectId)
                  : "Без проекта"}
              </span>
            </li>
          ))}
        </ul>
        <div className="flex gap-4">
          {offset > 0 && (
            <button onClick={() => setOffset(offset - batchSize)}>Назад</button>
          )}
          {notes.length === batchSize && (
            <button onClick={() => setOffset(offset + batchSize)}>Далее</button>
          )}
        </div>
      </main>
      <aside aria-label="Редактор заметки">
        {edit ? (
          <Inspector
            key={edit.id}
            note={edit}
            projects={catalog.projects}
            save={async (text, projectId, done) => {
              const row = edit.id
                ? await rpc.call("update", {
                    id: edit.id,
                    text,
                    projectId,
                    done,
                  })
                : await rpc.call("add", {
                    text,
                    done,
                    ...projectInput(projectId ?? undefined),
                  });
              setEdit((current) => (current?.id === edit.id ? row : current));
              await refresh();
            }}
            open={async (id) => setEdit(await rpc.call("read", { id }))}
          />
        ) : (
          <p>Выберите заметку</p>
        )}
      </aside>
    </section>
  );
}
function Inspector({
  note,
  projects,
  save,
  open,
}: {
  note: Note;
  projects: Project[];
  save: (
    text: string,
    projectId: string | null,
    done: boolean,
  ) => Promise<void>;
  open: (id: string) => Promise<void>;
}) {
  const [text, setText] = useState(note.text),
    [project, setProject] = useState(note.projectId ?? ""),
    [status, setStatus] = useState(""),
    [busy, setBusy] = useState(false);
  const [done, setDone] = useState(note.done);
  useEffect(() => setDone(note.done), [note.done]);
  return (
    <>
      <h2>{note.id ? "Редактирование" : "Новая заметка"}</h2>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await save(text, project || null, done);
            setStatus("Сохранено");
          } catch (e) {
            setStatus(String(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Текст заметки
          <textarea
            value={text}
            maxLength={4000}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <label>
          Проект
          <select
            aria-label="Проект"
            value={project}
            onChange={(e) => setProject(e.target.value)}
          >
            <option value="">Без проекта</option>
            {project && !projects.some((p) => p.id === project) && (
              <option value={project}>{project}</option>
            )}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={done}
            onChange={(e) => setDone(e.target.checked)}
          />{" "}
          Выполнено
        </label>
        <button disabled={busy || !text.trim()}>Сохранить</button>
        <p role="status">{status}</p>
      </form>
      {note.id && <MaterialPanel id={note.id} open={open} />}
    </>
  );
}
export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "notes",
    path: "notes",
    title: "Заметки",
    icon: "ListTodo",
    component: Page,
  });
  app.slots.experimental_appOverlay({ id: "capture", component: Overlay });
  app.slots.commandPaletteAction({
    id: "add-note",
    title: "Добавить заметку",
    run: (ctx) => open(ctx.projectId),
  });
});
