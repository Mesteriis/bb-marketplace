import type { AlertDelivery } from "../../core/message-alerts.ts";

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
