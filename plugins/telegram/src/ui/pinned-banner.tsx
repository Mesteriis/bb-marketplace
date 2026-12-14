import { List } from "lucide-react";
import { useEffect, useState } from "react";
import type { Message } from "../core/demo.ts";
import { useTelegramLocale } from "./i18n/index.tsx";
import { displayMessagePreview } from "./i18n/message-labels.ts";

// Keyed by chat so a late reply cannot appear in the next conversation.
export function PinnedBanner({ chatId, load, revision, deleted, fallback, open, showAll }: {
  chatId: string;
  load?: (id: string) => Promise<Message | null>;
  revision?: number;
  deleted?: ReadonlySet<string>;
  fallback?: string;
  open?: (messageId: string) => void;
  showAll?: () => void;
}) {
  const { t: tr } = useTelegramLocale();
  const [message, setMessage] = useState<Message | null>(null);
  useEffect(() => {
    if (!load || !chatId) return;
    let current = true;
    void load(chatId).then(
      result => { if (current) setMessage(result); },
      () => {}, // Keep the last known pin on transient failures.
    );
    return () => { current = false; };
  }, [chatId, revision, load]);

  const text = message ? !deleted?.has(message.id) && displayMessagePreview(message, tr) : fallback;
  if (!text) return null;
  return <div className="mtg-pinned">
    {message && open
      ? <button type="button" className="mtg-pinned-open" onClick={() => open(message.id)}>
        <strong>{tr("Pinned message")}</strong><span>{text}</span>
      </button>
      : <div><strong>{tr("Pinned message")}</strong><p>{text}</p></div>}
    {showAll && <button type="button" className="mtg-reply-action" title={tr("All pinned messages")}
      aria-label={tr("All pinned messages")} onClick={showAll}><List size={17} aria-hidden="true" /></button>}
  </div>;
}
