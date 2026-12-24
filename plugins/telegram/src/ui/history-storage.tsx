import { useCallback, useEffect, useRef, useState } from "react";
import { storageCommand, type StorageActions, type StorageCommand, type StorageSummary } from "../core/local-storage.ts";
import { formatSize } from "./format-size.ts";
import { useTelegramLocale } from "./i18n/index.tsx";

type Archive = StorageSummary["archives"][number];
const labels: Record<Archive["state"], string> = {
  partial: "Loading history", checking: "Checking for changes", complete: "History up to date",
  waiting: "Waiting to retry", stopped: "Stopped", blocked: "Unavailable",
};

// A status read may finish after a command or after the panel has changed.
function useStorage(actions: StorageActions, id?: string) {
  const [data, setData] = useState<StorageSummary>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const request = useCallback(async (command?: StorageCommand) => {
    const current = ++sequence.current;
    if (command) setBusy(true);
    setError("");
    try {
      const result = command ? await actions.change(command) : await actions.status();
      if (current !== sequence.current) return false;
      setData(result);
      return true;
    } catch {
      if (current === sequence.current) setError(command ? "Could not update local history." : "Could not load local history.");
      return false;
    } finally {
      if (current === sequence.current) setBusy(false);
    }
  }, [actions]);
  useEffect(() => {
    setData(undefined);
    void request();
    return () => { sequence.current++; };
  }, [request, id]);
  useEffect(() => {
    if (busy || error || !data || data.paused || !data.archives.some(a => (!id || id === a.id) && a.enabled &&
      (a.state !== "complete" || a.media && a.mediaPending > 0))) return;
    const timer = setTimeout(() => { void request(); }, 3000);
    return () => clearTimeout(timer);
  }, [data, busy, error, id, request]);
  const { t: tr } = useTelegramLocale();
  const notice = error ? <div role="alert">{tr(error)}{" "}
    <button type="button" className="mtg-action" onClick={() => void request()}>{tr("Retry")}</button></div>
    : !data && <p role="status">{tr("Loading local history…")}</p>;
  return { data, busy, request, notice };
}

function ArchiveStatus({ item, paused }: { item: Archive; paused: boolean }) {
  const { t: tr, locale } = useTelegramLocale();
  return <div className="mtg-archive-status">
    <strong>{tr(item.enabled && paused ? "Archiving paused" : labels[item.state])}</strong>
    <span>{tr("{0} messages · {1}", [item.messages.toLocaleString(locale), formatSize(item.bytes, locale)])}</span>
    {(item.media || item.mediaBytes > 0) && <span>{tr("Attachments · {0}", [formatSize(item.mediaBytes, locale)])}
      {item.media && tr(" · {0} pending · {1} skipped", [item.mediaPending, item.mediaBlocked])}</span>}
  </div>;
}

function ArchiveOptions({ id, item, busy, request }: {
  id: string; item?: Archive; busy: boolean; request: (command: StorageCommand) => Promise<boolean>;
}) {
  const { t: tr } = useTelegramLocale();
  const save = (enabled: boolean, media: boolean) => void request({ action: "configure", id, enabled, media });
  return <>
    <label><input type="checkbox" checked={!!item?.enabled} disabled={busy}
      onChange={event => save(event.currentTarget.checked, false)} />{tr("Keep full history on this device")}</label>
    {item?.enabled && <label><input type="checkbox" disabled={busy} checked={item.media}
      onChange={event => save(true, event.currentTarget.checked)} />{tr("Download attachments too")}</label>}
    {item?.media && <small>{tr("Eligible files use the Telegram media cache and may be cleared.")}</small>}
  </>;
}

type ChatProps = { id: string; actions: StorageActions };
export function ChatArchive({ restricted, ...props }: ChatProps & { restricted?: boolean }) {
  const { t: tr } = useTelegramLocale();
  return restricted ? <p>{tr("Archiving is unavailable for this protected chat.")}</p> : <ChatStorage {...props} />;
}

function ChatStorage({ id, actions }: ChatProps) {
  const { t: tr } = useTelegramLocale();
  const { data, busy, request, notice } = useStorage(actions, id);
  const item = data?.archives.find(a => a.id === id);
  return <div className="mtg-history-storage" aria-busy={busy}>
    {data && <>
      <ArchiveOptions id={id} item={item} busy={busy} request={request} />
      {item && <ArchiveStatus item={item} paused={data.paused} />}
      <small>{tr("Only available history is saved. Protected and disappearing messages are excluded. AI access stays unchanged.")}</small>
      {item && <small>{tr("Turning this off keeps saved history. Manage it in Media and storage.")}</small>}
    </>}
    {notice}
  </div>;
}

function Limits({ data, busy, request }: {
  data: StorageSummary; busy: boolean; request: (command: StorageCommand) => Promise<boolean>;
}) {
  const { t: tr } = useTelegramLocale();
  const [cache, setCache] = useState(String(data.cacheMb));
  const [media, setMedia] = useState(String(data.mediaMb));
  const parsed = storageCommand.safeParse({ action: "limits", paused: data.paused, cacheMb: Number(cache), mediaMb: Number(media) });
  return <form className="mtg-history-limits" onSubmit={event => {
    event.preventDefault();
    if (parsed.success && !busy) void request(parsed.data);
  }}>
    <label>{tr("Recent messages (MiB)")}<input type="number" min={1} max={2048} required value={cache}
      onChange={event => setCache(event.currentTarget.value)} /></label>
    <label>{tr("Archive attachments (MiB)")}<input type="number" min={1} max={102400} required value={media}
      onChange={event => setMedia(event.currentTarget.value)} /></label>
    <button type="submit" className="mtg-action" disabled={busy || !parsed.success ||
      (Number(cache) === data.cacheMb && Number(media) === data.mediaMb)}>{tr("Save limits")}</button>
  </form>;
}

export function LocalStorageSettings({ actions }: { actions: StorageActions }) {
  const { t: tr, locale } = useTelegramLocale();
  const { data, busy, request, notice } = useStorage(actions);
  const [deleting, setDeleting] = useState<string>();
  return <div className="mtg-history-storage" aria-busy={busy}>
    <h2>{tr("Local history")}</h2>
    {notice}
    {data && <>
      <div className="mtg-history-actions">
        <strong>{tr("{0} messages · {1}", [data.cacheMessages.toLocaleString(locale), formatSize(data.cacheBytes, locale)])}</strong>
        <button type="button" className="mtg-action" disabled={busy || !data.cacheBytes}
          onClick={() => void request({ action: "clearCache" })}>{tr("Clear recent messages")}</button>
      </div>
      <small>{tr("This clears the local chat list and recent messages. Archives and Telegram messages are kept.")}</small>
      <Limits key={data.cacheMb + "/" + data.mediaMb} data={data} busy={busy} request={request} />
      <small>{tr("The file limit applies to new downloads. Archive text is outside the cache limit.")}</small>
      <div className="mtg-history-actions">
        <h3>{tr("Chat archives")}</h3>
        <button type="button" className="mtg-action" disabled={busy}
          onClick={() => void request({ action: "limits", cacheMb: data.cacheMb, mediaMb: data.mediaMb, paused: !data.paused })}>
          {tr(data.paused ? "Resume archiving" : "Pause archiving")}
        </button>
      </div>
      {!data.archives.length && <small>{tr("Enable full history in a chat’s settings to see it here.")}</small>}
      {data.archives.map(item => <article key={item.id}>
        <strong><bdi>{item.name}</bdi></strong>
        <ArchiveStatus item={item} paused={data.paused} />
        <ArchiveOptions id={item.id} item={item} busy={busy} request={request} />
        {deleting === item.id ? <div role="group" aria-label={tr("Delete archive")}>
          <p>{tr("Remove this local archive and stop archiving? Telegram messages and the media cache are kept.")}</p>
          <div className="mtg-history-actions">
            <button type="button" className="mtg-action" disabled={busy} onClick={() => setDeleting(undefined)}>{tr("Cancel")}</button>
            <button type="button" className="mtg-action mtg-archive-remove" disabled={busy}
              onClick={async () => {
                if (await request({ action: "remove", id: item.id, confirmed: true })) setDeleting(undefined);
              }}>{tr("Confirm deletion")}</button>
          </div>
        </div> : <button type="button" className="mtg-action mtg-archive-remove" disabled={busy}
          onClick={() => setDeleting(item.id)}>{tr("Delete archive")}</button>}
      </article>)}
    </>}
  </div>;
}
