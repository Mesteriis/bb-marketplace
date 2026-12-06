import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import {
  closeThreadOsNotification,
  showAssignedTaskNotification,
  showExternalNotification,
  showThreadResponseNotification,
  syncAppBadge,
} from "./desktop-alerts";

function thread(
  overrides: Partial<PluginSidebarThread> = {},
): PluginSidebarThread {
  return {
    id: "thr_1",
    projectId: "proj_1",
    title: "Hello",
    titleFallback: null,
    parentThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    hasPendingInteraction: false,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
      goals: 0,
    },
    indicator: "unread-success",
    indicatorLabel: null,
    isUnread: true,
    isPinned: false,
    isArchived: false,
    environment: null,
    host: null,
    createdAt: 100,
    updatedAt: 100,
    lastReadAt: 100,
    latestAttentionAt: 100,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("syncAppBadge", () => {
  it("sets the badge when the Badging API exists", async () => {
    const setAppBadge = vi.fn(async () => undefined);
    const clearAppBadge = vi.fn(async () => undefined);
    const postMessage = vi.fn();
    vi.stubGlobal("navigator", {
      setAppBadge,
      clearAppBadge,
      serviceWorker: {
        ready: Promise.resolve({
          active: { postMessage },
          getNotifications: async () => [],
        }),
      },
    });
    await syncAppBadge(3);
    expect(setAppBadge).toHaveBeenCalledWith(3);
    expect(postMessage).toHaveBeenCalledWith({
      type: "np-sync-badge",
      count: 3,
    });
  });

  it("clears the badge at zero", async () => {
    const setAppBadge = vi.fn(async () => undefined);
    const clearAppBadge = vi.fn(async () => undefined);
    const close = vi.fn();
    const postMessage = vi.fn();
    vi.stubGlobal("navigator", {
      setAppBadge,
      clearAppBadge,
      serviceWorker: {
        ready: Promise.resolve({
          active: { postMessage },
          getNotifications: async () => [{ close }],
        }),
      },
    });
    await syncAppBadge(0);
    expect(clearAppBadge).toHaveBeenCalled();
    expect(setAppBadge).toHaveBeenCalledWith(0);
    expect(close).toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith({
      type: "np-sync-badge",
      count: 0,
    });
  });
});

describe("showThreadResponseNotification", () => {
  it("returns false when permission is not granted", () => {
    vi.stubGlobal("Notification", {
      permission: "denied",
    });
    expect(showThreadResponseNotification(thread(), () => undefined)).toBe(
      false,
    );
  });

  it("creates a tagged notification when granted", () => {
    const NotificationMock = vi.fn(function NotificationMock(
      this: { onclick: null | (() => void); close: () => void },
      _title: string,
      _opts: unknown,
    ) {
      this.onclick = null;
      this.close = vi.fn();
    });
    Object.assign(NotificationMock, {
      permission: "granted" as NotificationPermission,
    });
    vi.stubGlobal("Notification", NotificationMock);
    vi.stubGlobal("window", { focus: vi.fn() });

    expect(showThreadResponseNotification(thread(), () => undefined)).toBe(
      true,
    );
    expect(NotificationMock).toHaveBeenCalledWith("Hello", {
      body: "Agent responded",
      tag: "bb-notifications-pro:thread:thr_1",
    });
  });
});

function grantedNotificationMock() {
  const instances: Array<{
    onclick: null | (() => void);
    onclose: null | (() => void);
    close: ReturnType<typeof vi.fn>;
  }> = [];
  const NotificationMock = vi.fn(function NotificationMock(
    this: {
      onclick: null | (() => void);
      onclose: null | (() => void);
      close: ReturnType<typeof vi.fn>;
    },
  ) {
    this.onclick = null;
    this.onclose = null;
    this.close = vi.fn();
    instances.push(this);
  });
  Object.assign(NotificationMock, {
    permission: "granted" as NotificationPermission,
  });
  return { NotificationMock, instances };
}

describe("closeThreadOsNotification", () => {
  it("replaces the tag and closes when permission is granted", () => {
    const { NotificationMock, instances } = grantedNotificationMock();
    vi.stubGlobal("Notification", NotificationMock);
    vi.stubGlobal("window", { focus: vi.fn() });

    closeThreadOsNotification("thr_1");
    expect(NotificationMock).toHaveBeenCalledWith(" ", {
      body: " ",
      tag: "bb-notifications-pro:thread:thr_1",
      silent: true,
    });
    expect(instances[0]?.close).toHaveBeenCalled();
  });

  it("closes the original toast and does not post a blank one on macOS", () => {
    const { NotificationMock, instances } = grantedNotificationMock();
    vi.stubGlobal("Notification", NotificationMock);
    vi.stubGlobal("window", {
      focus: vi.fn(),
      bbDesktop: { platform: "macos" },
    });

    expect(showThreadResponseNotification(thread(), () => undefined)).toBe(
      true,
    );
    closeThreadOsNotification("thr_1");

    expect(NotificationMock).toHaveBeenCalledTimes(1);
    expect(NotificationMock).toHaveBeenCalledWith("Hello", {
      body: "Agent responded",
      tag: "bb-notifications-pro:thread:thr_1",
    });
    expect(instances[0]?.close).toHaveBeenCalled();
  });
});

describe("showAssignedTaskNotification", () => {
  it("creates a tagged assigned-task notification", () => {
    const NotificationMock = vi.fn(function NotificationMock(
      this: { onclick: null | (() => void); close: () => void },
      _title: string,
      _opts: unknown,
    ) {
      this.onclick = null;
      this.close = vi.fn();
    });
    Object.assign(NotificationMock, {
      permission: "granted" as NotificationPermission,
    });
    vi.stubGlobal("Notification", NotificationMock);
    vi.stubGlobal("window", { focus: vi.fn() });

    expect(
      showAssignedTaskNotification(
        {
          title: "Notify on assign",
          body: "Assigned to you · NP-2",
          taskId: "tid_1",
        },
        () => undefined,
      ),
    ).toBe(true);
    expect(NotificationMock).toHaveBeenCalledWith("Notify on assign", {
      body: "Assigned to you · NP-2",
      tag: "bb-notifications-pro:assigned_task:tid_1",
    });
  });
});

describe("showExternalNotification", () => {
  it("creates a tagged toast and runs onOpen on click", () => {
    const instances: Array<{ onclick: null | (() => void) }> = [];
    const NotificationMock = vi.fn(function NotificationMock(
      this: { onclick: null | (() => void); close: () => void },
      _title: string,
      _opts: unknown,
    ) {
      this.onclick = null;
      this.close = vi.fn();
      instances.push(this);
    });
    Object.assign(NotificationMock, {
      permission: "granted" as NotificationPermission,
    });
    vi.stubGlobal("Notification", NotificationMock);
    vi.stubGlobal("window", { focus: vi.fn() });
    const onOpen = vi.fn();

    expect(
      showExternalNotification(
        {
          title: "Assigned: TB-1",
          body: "Write the report",
          tag: "bb-notifications-pro:external:tb1",
        },
        onOpen,
      ),
    ).toBe(true);
    expect(NotificationMock).toHaveBeenCalledWith("Assigned: TB-1", {
      body: "Write the report",
      tag: "bb-notifications-pro:external:tb1",
    });
    instances[0]?.onclick?.();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("returns false without permission", () => {
    const NotificationMock = vi.fn();
    Object.assign(NotificationMock, {
      permission: "denied" as NotificationPermission,
    });
    vi.stubGlobal("Notification", NotificationMock);
    vi.stubGlobal("window", {});
    expect(
      showExternalNotification({ title: "t", body: "", tag: "x" }, () => {}),
    ).toBe(false);
    expect(NotificationMock).not.toHaveBeenCalled();
  });
});
