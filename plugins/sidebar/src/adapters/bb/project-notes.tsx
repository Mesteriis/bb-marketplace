import { useEffect, useState } from "react";
import { useSdk, type PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { z } from "zod";
const topic = z.object({ id: z.string(), text: z.string(), done: z.boolean() });
export function ProjectNotes({ subPath }: PluginNavPanelProps) {
  return subPath ? <TopicList key={subPath} subPath={subPath} /> : null;
}
function TopicList({ subPath }: { subPath: string }) {
  const { plugins } = useSdk();
  const [rows, set] = useState<z.infer<typeof topic>[]>([]),
    [error, fail] = useState(""),
    [busy, working] = useState(""),
    [loaded, ready] = useState(false),
    [revision, refresh] = useState(0);
  useEffect(() => {
    let live = true;

    async function read() {
      try {
        const projectId = decodeURIComponent(subPath);
        const result = [];
        for (let offset = 0; ; offset += 50) {
          const batch = await plugins.callRpc({
            pluginId: "makosh-notes",
            method: "list",
            input: { projectId, done: false, offset },
            outputSchema: topic.array(),
          });
          if (!live) return;
          result.push(...batch);
          if (batch.length < 50) break;
        }
        set(result);
        fail("");
        ready(true);
      } catch (e) {
        if (live) fail(String(e));
      }
    }
    void read();
    const focus = () => refresh((v) => v + 1);
    window.addEventListener("focus", focus);
    const timer = setInterval(focus, 30000);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", focus);
    };
  }, [plugins, subPath, revision]);
  return (
    <section className="p-3">
      <h2>Открытые темы {loaded && rows.length}</h2>
      {error && (
        <p role="alert">
          {error}{" "}
          <button onClick={() => refresh((v) => v + 1)}>Повторить</button>
        </p>
      )}
      {!loaded && !error && <p>Загрузка…</p>}
      {loaded && !rows.length && <p role="status">Все темы закрыты</p>}
      {rows.map((n) => (
        <label key={n.id} className="flex items-start gap-2 border-b py-2">
          <input
            type="checkbox"
            checked={busy === n.id}
            disabled={!!busy}
            onChange={async () => {
              working(n.id);
              try {
                await plugins.callRpc({
                  pluginId: "makosh-notes",
                  method: "update",
                  input: { id: n.id, done: true },
                  outputSchema: topic,
                });
                refresh((v) => v + 1);
              } catch (e) {
                fail(String(e));
              } finally {
                working("");
              }
            }}
          />
          {n.text}
        </label>
      ))}
    </section>
  );
}
