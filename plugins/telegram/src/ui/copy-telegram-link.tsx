import { useTelegramLocale } from "./i18n/index.tsx";
import { Link2 } from "lucide-react";
import { useState } from "react";
import type { MessageLinkTarget } from "../core/contract.ts";

export type MessageLinkLoader = (id: string, messageId: string, target?: MessageLinkTarget) => Promise<string | null>;

// One whole phrase per kind: Russian cannot take the noun as a placeholder.
const linkLabels = {
  message: ["Copy Telegram message link", "Telegram message link"],
  topic: ["Copy Telegram topic link", "Telegram topic link"],
  story: ["Copy Telegram story link", "Telegram story link"],
  "story album": ["Copy Telegram story album link", "Telegram story album link"],
  "playback position": ["Copy Telegram playback position link", "Telegram playback position link"],
  "poll option": ["Copy Telegram poll option link", "Telegram poll option link"],
  album: ["Copy Telegram album link", "Telegram album link"],
  "checklist task": ["Copy Telegram checklist task link", "Telegram checklist task link"],
} as const;

export function CopyTelegramLink({ chatId, messageId, load, kind = "message", target, itemLabel }: {
  chatId: string; messageId: string; load: MessageLinkLoader; kind?: "message" | "topic" | "story" | "story album" | "playback position";
  target?: MessageLinkTarget; itemLabel?: string;
}) {
  const { t: tr } = useTelegramLocale();
  const [status, setStatus] = useState<"busy" | "copied" | "unavailable">();
  const [link, setLink] = useState<string>();

  async function copy() {
    setStatus("busy");
    setLink(undefined);
    try {
      const url = target ? await load(chatId, messageId, target) : await load(chatId, messageId);
      if (!url) { setStatus("unavailable"); return; }
      try {
        await navigator.clipboard.writeText(url);
        setStatus("copied");
      } catch {
        setStatus(undefined);
        setLink(url);
      }
    } catch { setStatus("unavailable"); }
  }

  const [copyLabel, linkLabel] = linkLabels[target?.kind ?? kind];
  const label = tr(copyLabel);
  return <>
    <button type="button" className="mtg-reply-action" aria-label={itemLabel ? tr("{0} for {1}", [label, itemLabel]) : label}
      title={label} disabled={status === "busy"} onClick={() => void copy()}><Link2 size={15} aria-hidden="true" /></button>
    {status === "copied" && <span role="status">{tr("Telegram link copied")}</span>}
    {status === "unavailable" && <span role="status">{tr("Telegram link unavailable")}</span>}
    {link && <input aria-label={tr(linkLabel)} value={link} readOnly onFocus={(event) => event.currentTarget.select()} />}
  </>;
}
