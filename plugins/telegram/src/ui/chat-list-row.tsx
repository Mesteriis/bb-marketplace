import { memo, type DragEvent, type KeyboardEvent, type MouseEvent, type RefObject } from "react";
import { Heart, Pin } from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import type { Chat, Message } from "../core/demo.ts";
import type { TelegramFolder } from "../core/contract.ts";
import { Avatar, type AvatarLoader } from "./avatar.tsx";
import { folderColors } from "./folder-colors.ts";
import { useTelegramLocale } from "./i18n/index.tsx";
import { displayMessagePreview } from "./i18n/message-labels.ts";

export type ChatRowActions = {
  press(chat: Chat): void;
  cancelPress(): void;
  select(chat: Chat): void;
  context(chat: Chat, event: MouseEvent): void;
  key(chat: Chat, event: KeyboardEvent): void;
  startDrag(chat: Chat, event: DragEvent): void;
  endDrag(): void;
};

export const ChatListRow = memo(function ChatListRow({
  chat, selected, latest, folders, loadAvatar, timestamp, linkLabel, preview, draggable, actions,
}: {
  chat: Chat;
  selected: boolean;
  latest?: Message;
  folders?: TelegramFolder[];
  loadAvatar?: AvatarLoader;
  timestamp?: string;
  linkLabel?: string;
  preview: boolean;
  draggable: boolean;
  actions: RefObject<ChatRowActions | undefined>;
}) {
  const { t: tr } = useTelegramLocale();
  const tags = chat.folderIds && folders?.filter(({ id, color }) =>
    color !== undefined && color >= 0 && chat.folderIds?.includes(id));
  const date = latest?.timestamp ? new Date(latest.timestamp * 1000) : undefined;
  return <li>
    <Button type="button" variant="ghost" className="mtg-row" aria-current={selected ? "true" : undefined}
      data-context-label={tr("Open chat")}
      onContextMenu={event => actions.current?.context(chat, event)}
      onKeyDown={event => actions.current?.key(chat, event)}
      data-chat-preview-id={preview ? chat.id : undefined}
      aria-keyshortcuts={preview ? "Control+]" : undefined}
      draggable={draggable}
      onPointerDown={event => {
        if (preview && !selected && event.pointerType === "mouse" && event.button === 0
          && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) actions.current?.press(chat);
      }}
      onPointerCancel={() => actions.current?.cancelPress()}
      onPointerLeave={() => actions.current?.cancelPress()}
      onDragStart={event => {
        actions.current?.cancelPress();
        actions.current?.startDrag(chat, event);
      }}
      onDragEnd={() => actions.current?.endDrag()}
      onClick={event => {
        if (!event.detail) actions.current?.cancelPress();
        actions.current?.select(chat);
      }}>
      <Avatar key={chat.avatarFileId} chat={chat} load={loadAvatar} />
      <span className="mtg-row-body">
        <span className="mtg-row-line"><strong title={chat.name}>{chat.name}</strong>
          <time title={latest?.time} dateTime={date?.toISOString()}>{timestamp}</time></span>
        <span className="mtg-row-line">
          <span className="mtg-preview">
            {latest?.outgoing && <b>{tr("You: ")}</b>}
            {linkLabel ? tr(linkLabel) : displayMessagePreview(latest, tr) ?? tr("No messages")}
          </span>
          {!!chat.unreadMentions && <span className="mtg-unread-mentions"
            aria-label={tr("{0} unread mentions or replies", [chat.unreadMentions])}>@{chat.unreadMentions}</span>}
          {!!chat.unreadReactions && <span className="mtg-unread-reactions"
            aria-label={tr("{0} messages with unread reactions", [chat.unreadReactions])}>
            <Heart size={12} aria-hidden="true" />{chat.unreadReactions}
          </span>}
          {chat.pinnedInList && <Pin size={12} role="img" aria-label={tr("Pinned chat")} />}
          {(!!chat.unread || chat.markedUnread) && <span className="mtg-unread"
            aria-label={chat.unread ? tr("{0} unread", [chat.unread]) : tr("Marked unread")}>{chat.unread || "•"}</span>}
        </span>
        {!!tags?.length && <span className="mtg-row-folder-tags" aria-label={tr("Folders")}>
          {tags.map(({ id, color, title }) => <span key={id} title={title}
            style={{ color: color === undefined ? undefined : folderColors[color]?.value }}>{title}</span>)}
        </span>}
      </span>
    </Button>
  </li>;
});
