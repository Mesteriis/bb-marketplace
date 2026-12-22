// Decides who shows a Telegram notification and when. Delivery is a port: the BB page shows it
// with the browser, another shell can show it natively.
import type { MessageNotification, MessageNotificationEvent } from "./contract.ts";

export type AlertHandle = { close(): void };
export type AlertDelivery = {
  available(): boolean;
  show(alert: { key: string; title: string; body: string; silent: boolean }, onOpen: () => void): AlertHandle | undefined;
};

const claimMs = 10 * 60_000;
// Viewers report every 10 seconds; a vanished window stops silencing its chat soon after.
const viewMs = 25_000;
const freshMs = 15_000;
const remembered = 128;

/** Shared by all documents: one claim per notification, none for a conversation somebody is looking at. */
export function createAlertClaims(now: () => number) {
  const claimed = new Map<string, { until: number; claimant?: string }>();
  const views = new Map<string, { chatId: string; topicId?: number; until: number }>();
  // An open chat covers its messages outside topics, an open topic only its own.
  function viewed(chatId: string, topicId?: number) {
    for (const [view, entry] of views) {
      if (entry.until <= now()) views.delete(view);
      else if (entry.chatId === chatId && entry.topicId === topicId) return true;
    }
    return false;
  }
  return {
    view(view: string, chatId: string | null, topicId?: number) {
      if (chatId === null) views.delete(view);
      else if (views.size < 64 || views.has(view)) views.set(view, { chatId, topicId, until: now() + viewMs });
    },
    claim(key: string, chatId: string, topicId?: number, claimant?: string): boolean {
      if ((claimed.get(key)?.until ?? 0) > now()) return false;
      // A refusal is kept as nobody's claim, so no other document announces what was on screen.
      const granted = !viewed(chatId, topicId);
      claimed.delete(key);
      claimed.set(key, { until: now() + claimMs, ...(granted ? { claimant } : {}) });
      if (claimed.size > remembered) claimed.delete(claimed.keys().next().value!);
      return granted;
    },
    /** For a claimer that could not show it; another document may then claim it. */
    giveUp(key: string, claimant: string): boolean {
      return claimed.get(key)?.claimant === claimant && claimed.delete(key);
    },
    release(keys: readonly string[]) { for (const key of keys) claimed.delete(key); },
    clear() { claimed.clear(); },
  };
}

type Entry = { notice: MessageNotification; received: number; announced: boolean; gaveUp?: true; handle?: AlertHandle };

export function createAlertPresenter({ delivery, claim, release, open, now, fallback, delayMs = 0 }: {
  delivery: AlertDelivery;
  claim: (connectionId: string, notice: MessageNotification) => Promise<boolean>;
  /** Gives back a claim this document took and did not use. */
  release: (connectionId: string, notice: MessageNotification) => void;
  /** How long to let a preferred document claim first. */
  delayMs?: number;
  open: (connectionId: string, notice: MessageNotification) => void;
  now: () => number;
  fallback: () => string;
}) {
  let connection: string | undefined;
  const entries = new Map<string, Entry>();
  const stale = (entry: Entry) => now() - entry.received >= freshMs;
  function drop(key: string) {
    entries.get(key)?.handle?.close();
    entries.delete(key);
  }
  async function announce(connectionId: string, notice: MessageNotification, entry: Entry) {
    if (entry.announced || notice.pendingMessage || !delivery.available()) return;
    entry.announced = true;
    if (delayMs) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (entries.get(notice.key) !== entry) return;
    }
    // Too old to announce, such as a push that loaded late: not worth a claim.
    if (stale(entry)) return;
    if (!await claim(connectionId, notice).catch(() => false)) return;
    // Removed or replaced while the claim was on its way: the server has dropped the claim too.
    if (entries.get(notice.key) !== entry) return;
    if (!stale(entry)) {
      entry.handle = delivery.show({ key: `${connectionId}:${notice.key}`, title: notice.title ?? "Telegram",
        body: notice.preview ?? fallback(), silent: notice.silent === true }, () => open(connectionId, notice));
      if (entry.handle) return;
    }
    // It could not show this one (mobile Chrome, or too late by now). The release comes back to
    // this document too, which must not claim it again.
    entry.gaveUp = true;
    release(connectionId, notice);
  }
  function close() {
    for (const key of [...entries.keys()]) drop(key);
  }
  return {
    close,
    /** Another document gave the notification up. */
    async released(connectionId: string, key: string) {
      const entry = connectionId === connection ? entries.get(key) : undefined;
      if (!entry || entry.gaveUp || entry.handle) return;
      entry.announced = false;
      await announce(connectionId, entry.notice, entry);
    },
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
        if (!entry) return;
        entry.notice = event.refreshed;
        await announce(connectionId, event.refreshed, entry);
        return;
      }
      if (entries.has(event.key)) return;
      const entry: Entry = { notice: event, received: now(), announced: false };
      entries.set(event.key, entry);
      if (entries.size > remembered) drop(entries.keys().next().value!);
      await announce(connectionId, event, entry);
    },
  };
}
