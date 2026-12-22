// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { createNotificationDelivery } from "../src/adapters/bb/desktop-message-notices.ts";

test("system notifications respect permission, pass silence through and open the exact alert", () => {
  class DesktopHost {
    static permission: NotificationPermission = "denied";
    static create = vi.fn();
    close = vi.fn();
    onclick?: () => void;
    constructor(title: string, options: NotificationOptions) {
      DesktopHost.create(title, options);
    }
  }
  const delivery = createNotificationDelivery(() => DesktopHost as unknown as typeof Notification);
  expect(delivery.available()).toBe(false);
  DesktopHost.permission = "granted";
  expect(delivery.available()).toBe(true);
  const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
  try {
    const open = vi.fn();
    const banner = delivery.show({ key: "fixture:1:5", title: "Fixture chat", body: "New message", silent: true }, open) as unknown as DesktopHost;
    expect(DesktopHost.create).toHaveBeenCalledExactlyOnceWith("Fixture chat", { body: "New message", silent: true, tag: "bb-telegram:fixture:1:5" });
    banner.onclick?.();
    expect(focus).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
    expect(banner.close).toHaveBeenCalledOnce();
  } finally {
    focus.mockRestore();
  }
});

test("a host without notifications or one that refuses to construct shows nothing", () => {
  const missing = createNotificationDelivery(() => undefined);
  expect(missing.available()).toBe(false);
  expect(missing.show({ key: "a", title: "t", body: "b", silent: false }, () => {})).toBeUndefined();
  class Refusing {
    static permission: NotificationPermission = "granted";
    constructor() { throw new TypeError("Illegal constructor"); }
  }
  const delivery = createNotificationDelivery(() => Refusing as unknown as typeof Notification);
  expect(delivery.show({ key: "a", title: "t", body: "b", silent: false }, () => {})).toBeUndefined();
});
