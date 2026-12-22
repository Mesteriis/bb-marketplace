import type { AlertDelivery } from "../../core/message-alerts.ts";

/**
 * The BB desktop app claims a notification at once; other documents (a browser, possibly on
 * another device) give it a head start. The app marks its windows with `window.bbDesktop` from
 * its preload; the plugin SDK has no equivalent.
 */
export function claimDelayMs(page: object = window): number {
  return (page as { bbDesktop?: unknown }).bbDesktop ? 0 : 400;
}

/** Notifications from the BB page. Permission is asked for only in Telegram's settings. */
export function createNotificationDelivery(host: () => typeof Notification | undefined = () => globalThis.Notification): AlertDelivery {
  return {
    available: () => host()?.permission === "granted",
    show({ key, title, body, silent }, onOpen) {
      const Host = host();
      if (!Host) return;
      try {
        const banner = new Host(title, { body, silent, tag: `bb-telegram:${key}` });
        banner.onclick = () => {
          try { window.focus(); } catch { /* The click can still open the message. */ }
          onOpen();
          banner.close();
        };
        return banner;
      } catch {
        return undefined;
      }
    },
  };
}
