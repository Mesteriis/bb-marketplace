import { useEffect, useState, useCallback, useRef } from "react";
import { useRpc, useRealtime } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../../../server";
import { fileLimit, type details, type attachment } from "../../core/materials";
import type { z } from "zod";
import type { Note } from "../../core/contracts";

function FileRow({ file }: { file: z.infer<typeof attachment> }) {
  const rpc = useRpc<typeof rpcContract>();
  const [url, setUrl] = useState(""),
    [error, report] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const image = ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(
    file.mime,
  );
  useEffect(() => {
    if (!image) return;
    let live = true;
    rpc.call("file", { id: file.id }).then(
      (v) => {
        if (live) setUrl("data:" + file.mime + ";base64," + v.data);
      },
      (e) => live && report(String(e)),
    );
    return () => {
      live = false;
    };
  }, [rpc, file.id, file.mime, image]);
  async function download() {
    try {
      const v = await rpc.call("file", { id: file.id });
      const a = document.createElement("a");
      a.download = file.name;
      a.href = "data:application/octet-stream;base64," + v.data;
      a.click();
    } catch (e) {
      report(String(e));
    }
  }
  return (
    <div>
      {url && (
        <button
          onClick={() => dialog.current?.showModal()}
          aria-label={"Увеличить " + file.name}
        >
          <img
            style={{ maxHeight: 150, maxWidth: "100%" }}
            src={url}
            alt={file.name}
          />
        </button>
      )}
      {url && (
        <dialog ref={dialog}>
          <img src={url} alt={file.name} />
          <button onClick={() => dialog.current?.close()}>Закрыть</button>
        </dialog>
      )}
      <button onClick={download}>↓ {file.name}</button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function MaterialPanel({
  id,
  open,
}: {
  id: string;
  open: (id: string) => Promise<void>;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [data, set] = useState<z.infer<typeof details>>({
      files: [],
      links: [],
    }),
    [error, report] = useState(""),
    [query, search] = useState(""),
    [results, found] = useState<Note[]>([]),
    [busy, working] = useState(false);
  const load = useCallback(() => {
    rpc.call("details", { id }).then(set, (e) => report(String(e)));
  }, [rpc, id]);
  useEffect(load, [load]);
  useRealtime("notes-changed", load);
  useEffect(() => {
    let live = true;
    found([]);
    if (query.trim())
      rpc.call("list", { query }).then(
        (v) =>
          live &&
          found(
            v.filter(
              (n) => n.id !== id && !data.links.some((l) => l.id === n.id),
            ),
          ),
        (e) => live && report(String(e)),
      );
    return () => {
      live = false;
    };
  }, [query, id, rpc, data.links]);
  async function upload(files: File[]) {
    if (!files.length || busy) return;
    working(true);
    report("");
    try {
      for (const f of files) {
        if (f.size > fileLimit) throw Error("Файл больше 4 МиБ");
        const encoded = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",")[1]);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(f);
        });
        await rpc.call("attach", {
          id,
          name: f.name,
          mime: f.type,
          data: encoded,
        });
        load();
      }
    } catch (e) {
      report(String(e));
    } finally {
      working(false);
    }
  }
  return (
    <section
      tabIndex={0}
      aria-label="Вложения и связи"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void upload(Array.from(e.dataTransfer.files));
      }}
      onPaste={(e) => {
        if (e.clipboardData.files.length) {
          e.preventDefault();
          void upload(Array.from(e.clipboardData.files));
        }
      }}
    >
      <h3>Вложения</h3>
      {data.files.map((f) => (
        <FileRow key={f.id} file={f} />
      ))}
      <label>
        Прикрепить файл{" "}
        <input
          type="file"
          multiple
          disabled={busy}
          onChange={(e) => {
            void upload(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
      </label>
      <h3>Связанные заметки</h3>
      {data.links.map((l) => (
        <button
          key={l.id}
          onClick={() => open(l.id).catch((e) => report(String(e)))}
        >
          ↔ {l.text}
        </button>
      ))}
      <input
        placeholder="Найти заметку для связи"
        aria-label="Найти заметку для связи"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      {results.map((n) => (
        <button
          key={n.id}
          onClick={async () => {
            try {
              await rpc.call("connect", { id, other: n.id });
              search("");
              load();
            } catch (e) {
              report(String(e));
            }
          }}
        >
          Связать · {n.text}
        </button>
      ))}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
