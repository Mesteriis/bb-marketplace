// Decides who shows a Telegram notification and when. Delivery is a port: the BB page shows it
// with the browser, another shell can show it natively.
import type { MessageNotification, MessageNotificationEvent } from "./contract.ts";

export type AlertHandle = { close(): void };
export type AlertDelivery = {
  available(): boolean;
  show(alert: { key: string; title: string; body: string; silent: boolean }, onOpen: () => void): AlertHandle | undefined;
};

const claimMs = 10 * 60_000;
const viewMs = 45_000;
const freshMs = 15_000;
const remembered = 128;

/** Shared by all documents: one claim per notification, none for a conversation somebody is looking at. */
export function createAlertClaims(now: () => number) {
  const claimed = new Map<string, number>();
  const views = new Map<string, { chatId: string; until: number }>();
  function viewed(chatId: string) {
    for (const [view, entry] of views) {
      if (entry.until <= now()) views.delete(view);
      else if (entry.chatId === chatId) return true;
    }
    return false;
  }
  return {
    view(view: string, chatId: string | null) {
      if (chatId === null) views.delete(view);
      else if (views.size < 64 || views.has(view)) views.set(view, { chatId, until: now() + viewMs });
    },
    claim(key: string, chatId: string, topicId?: number): boolean {
      if ((claimed.get(key) ?? 0) > now()) return false;
      claimed.delete(key);
      claimed.set(key, now() + claimMs);
      if (claimed.size > remembered) claimed.delete(claimed.keys().next().value!);
      // The open conversation covers its own messages, not those of a forum topic. A refusal is
      // kept as a claim so no other document announces what was already on screen.
      return topicId !== undefined || !viewed(chatId);
    },
    release(keys: readonly string[]) { for (const key of keys) claimed.delete(key); },
    clear() { claimed.clear(); },
  };
}

type Entry = { received: number; announced: boolean; handle?: AlertHandle };

export function createAlertPresenter({ delivery, claim, open, now, fallback }: {
  delivery: AlertDelivery;
  claim: (connectionId: string, notice: MessageNotification) => Promise<boolean>;
  open: (connectionId: string, notice: MessageNotification) => void;
  now: () => number;
  fallback: () => string;
}) {
  let connection: string | undefined;
  const entries = new Map<string, Entry>();
  function drop(key: string) {
    entries.get(key)?.handle?.close();
    entries.delete(key);
  }
  async function announce(connectionId: string, notice: MessageNotification, entry: Entry) {
    if (entry.announced || notice.pendingMessage || !delivery.available()) return;
    entry.announced = true;
    if (!await claim(connectionId, notice).catch(() => false)) return;
    // Removed, replaced or too old while the claim was on its way.
    if (entries.get(notice.key) !== entry || now() - entry.received >= freshMs) return;
    entry.handle = delivery.show({ key: `${connectionId}:${notice.key}`, title: notice.title ?? "Telegram",
      body: notice.preview ?? fallback(), silent: notice.silent === true }, () => open(connectionId, notice));
  }
  function close() {
    for (const key of [...entries.keys()]) drop(key);
  }
  return {
    close,
    async receive(connectionId: string, event: MessageNotificationEvent) {
      if (connectionId !== connection) {
        close();
        connection = connectionId;
      }
      if ("removed" in event) {
        event.removed.forEach(drop);
        return;
      }
      if ("refreshed" in event) {
        const entry = entries.get(event.refreshed.key);
        if (entry) await announce(connectionId, event.refreshed, entry);
        return;
      }
      if (entries.has(event.key)) return;
      const entry: Entry = { received: now(), announced: false };
      entries.set(event.key, entry);
      if (entries.size > remembered) drop(entries.keys().next().value!);
      await announce(connectionId, event, entry);
    },
  };
}
