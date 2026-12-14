import type { HistoryPage } from "../core/contract.ts";

const maxChats = 8;
const maxRows = 50;
const maxAgeMs = 120_000;

// Display only. Never restore drafts, read cursors or pagination from a snapshot.
export function createLatestHistory() {
  const entries = new Map<string, { messages: HistoryPage["messages"]; expires: number }>();
  return {
    get(id: string, now: number) {
      const entry = entries.get(id);
      return entry && now < entry.expires ? entry.messages : undefined;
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
