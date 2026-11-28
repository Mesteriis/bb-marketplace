import { projectInput } from "./src/adapters/bb/project-input";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  definePluginApp,
  useBbContext,
  useRpc,
  useRealtime,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import type { Note, Project } from "./src/core/contracts";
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
  const context = useBbContext();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("");
  const catalog = useProjects(true);
  const [offset, setOffset] = useState(0);
  const [notes, setNotes] = useState<Note[]>([]);
  const [edit, setEdit] = useState<Note | null>(null);
  const [error, setError] = useState("");
  const seq = useRef(0);
  const projectId =
    scope === "current" ? (context.projectId ?? undefined) : scope || undefined;
  const refresh = useCallback(async () => {
    const n = ++seq.current;
    try {
      const rows = await rpc.call("list", {
        query,
        offset,
        ...projectInput(projectId),
      });
      if (n === seq.current) {
        setNotes(rows);
        setError("");
      }
    } catch (e) {
      if (n === seq.current) setError(String(e));
    }
  }, [rpc, query, projectId, offset]);
  useEffect(() => {
    void refresh();
    return () => {
      seq.current++;
    };
  }, [refresh]);
  useRealtime("notes-changed", refresh);
  return (
    <section className="h-full overflow-auto">
      <main className="mx-auto grid max-w-2xl gap-4 p-4">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold">Заметки</h1>
          <button onClick={() => open(context.projectId ?? null)}>
            Добавить заметку
          </button>
        </header>
        <div className="flex flex-wrap gap-3">
          <label>
            Список{" "}
            <select
              value={scope}
              onChange={(e) => {
                setScope(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">Все записи</option>
              {context.projectId && (
                <option value="current">Этот проект</option>
              )}
              {catalog.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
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
              className="flex items-start gap-3 border-b border-border py-3"
            >
              <input
                type="checkbox"
                aria-label={"Завершено: " + n.text}
                checked={n.done}
                onChange={async (e) => {
                  try {
                    await rpc.call("update", {
                      id: n.id,
                      done: e.target.checked,
                    });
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
        {edit && (
          <Editor
            {...catalog}
            initialProject={edit.projectId}
            projectId={context.projectId}
            editing
            initial={edit.text}
            close={() => setEdit(null)}
            save={async (text, selected) => {
              await rpc.call("update", {
                id: edit.id,
                text,
                ...(edit.projectId === (selected ?? null)
                  ? {}
                  : { projectId: selected ?? null }),
              });
            }}
          />
        )}
      </main>
    </section>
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
