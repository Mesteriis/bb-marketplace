import { List } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Message } from "../core/demo.ts";
import { useTelegramLocale } from "./i18n/index.tsx";
import { displayMessagePreview } from "./i18n/message-labels.ts";
import type { PinnedMemory } from "./pinned-memory.ts";

// Keyed by chat so a late reply cannot appear in the next conversation.
export function PinnedBanner({ chatId, memory, load, revision, deleted, fallback, open, showAll }: {
  chatId: string;
  memory: PinnedMemory;
  load?: (id: string) => Promise<Message | null>;
  revision?: number;
  deleted?: ReadonlySet<string>;
  fallback?: string;
  open?: (messageId: string) => void;
  showAll?: () => void;
}) {
  const { t: tr } = useTelegramLocale();
  // `undefined` until the first answer: only then is there a place to hold.
  const [message, setMessage] = useState<Message | null>();
  const [failed, setFailed] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!load || !chatId) return;
    let current = true;
    void load(chatId).then(
      result => { if (current) setMessage(result); },
      // Keep the last known pin on transient failures, and no empty place where none was shown yet.
      () => { if (current) setFailed(true); },
    );
    return () => { current = false; };
  }, [chatId, revision, load]);

  const text = message ? !deleted?.has(message.id) && displayMessagePreview(message, tr) : fallback;
  // Read after the paint, when layout is already clean, so that measuring forces none.
  useEffect(() => {
    if (message === undefined) return;
    if (!text) return memory.forget(chatId);
    let task: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => { task = setTimeout(() => memory.remember(chatId, bar.current?.offsetHeight ?? 0)); });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(task);
    };
  }, [chatId, message, text, memory]);

  if (!text) {
    const room = message === undefined && !failed && load ? memory.recall(chatId) : undefined;
    return room ? <div className="mtg-pinned-room" aria-hidden="true" style={{ blockSize: room }} /> : null;
  }
  return <div ref={bar} className="mtg-pinned">
    {message && open
      ? <button type="button" className="mtg-pinned-open" onClick={() => open(message.id)}>
        <strong>{tr("Pinned message")}</strong><span>{text}</span>
      </button>
      : <div><strong>{tr("Pinned message")}</strong><p>{text}</p></div>}
    {showAll && <button type="button" className="mtg-reply-action" title={tr("All pinned messages")}
      aria-label={tr("All pinned messages")} onClick={showAll}><List size={17} aria-hidden="true" /></button>}
  </div>;
}
