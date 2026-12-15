import type { HistoryPage } from "../core/contract.ts";

const maxChats = 8;
const maxRows = 50;
const maxAgeMs = 120_000;

export function historyPreview(messages: HistoryPage["messages"], viewportHeight: number) {
  // Use the window as an upper bound without forcing layout on the history.
  // Reserve two extra rows beyond a screen of compact messages.
  let start = messages.length - Math.ceil(viewportHeight / 56) - 2;
  if (start <= 0) return messages;
  const album = messages[start]?.albumId;
  while (album && start > 0 && messages[start - 1]?.albumId === album) start--;
  return messages.slice(start);
}

// Display only. Never restore drafts, read cursors or pagination from a snapshot.
export function createLatestHistory() {
  const entries = new Map<string, { messages: HistoryPage["messages"]; expires: number }>();
  return {
    get(id: string, now: number, viewportHeight?: number) {
      const entry = entries.get(id);
      if (!entry || now >= entry.expires) return;
      const { messages } = entry;
      if (!viewportHeight) return messages;
      return historyPreview(messages, viewportHeight);
    },
    forget(id: string) {
      entries.delete(id);
    },
    remember(id: string, page: HistoryPage, now: number) {
      entries.delete(id);
      if (page.after || page.openAt || page.migration || page.unreadCount || !page.messages.length) return;
      const messages = page.messages.slice(-maxRows);
      if (messages.some(row => row.oneView || row.retained || row.pendingDelivery || row.failedDelivery)) return;
      entries.set(id, { messages, expires: now + maxAgeMs });
      if (entries.size > maxChats) entries.delete(entries.keys().next().value!);
    },
  };
}
