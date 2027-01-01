import { useState } from "react";
import { MAX_LIVE_SHOT_BYTES, type LiveRow } from "../../core/domain/live.ts";
import type { LiveShotRead } from "./port.ts";
import { readWithin } from "./live.ts";

const PNG = /^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/u;

function Shot({ runId, id, label, read }: { runId: string; id: string; label: string; read: LiveShotRead }) {
  const [value, set] = useState<{ png: string } | "loading" | "unavailable">();
  async function show() {
    set("loading");
    try {
      const { id: shown, png } = await readWithin(read(runId, id));
      set(shown === id && png.length <= 4 * Math.ceil(MAX_LIVE_SHOT_BYTES / 3) && PNG.test(png) ? { png } : "unavailable");
    } catch { set("unavailable"); }
  }
  return <div>
    <button type="button" aria-expanded={typeof value === "object"} disabled={value === "loading"}
      onClick={() => typeof value === "object" ? set(undefined) : void show()}>{typeof value === "object" ? "Скрыть снимок" : "Показать снимок"}</button>
    {value === "loading" && <small role="status">Загрузка снимка…</small>}
    {value === "unavailable" && <small role="status">Снимок недоступен</small>}
    {typeof value === "object" && <img style={{ display: "block", maxWidth: "100%", maxHeight: "65vh", objectFit: "contain", marginBlock: 8 }}
      alt={label} src={`data:image/png;base64,${value.png}`} />}
  </div>;
}

export function LiveEvidence({ row, runId, read }: { row: LiveRow; runId: string; read?: LiveShotRead }) {
  return <div className="ip-question-text">
    {row.did && <div><small>Что сделал:</small>{row.did}</div>}
    {row.saw && <div><small>Что увидел:</small>{row.saw}</div>}
    {row.shot && read && <Shot key={`${runId}:${row.shot}`} runId={runId} id={row.shot} label={`Снимок окна для ${row.id}`} read={read} />}
  </div>;
}
