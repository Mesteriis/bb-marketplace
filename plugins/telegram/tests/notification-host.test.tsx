// @vitest-environment jsdom
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import Database from "better-sqlite3";
import { afterEach, describe, expect, test, vi } from "vitest";
import activate from "../server.ts";
import { skipTimers } from "./status-polls.ts";
import * as credentials from "../src/adapters/bb/credentials.ts";
import * as tdjson from "../src/adapters/bb/tdjson.ts";
import * as telegram from "../src/adapters/bb/telegram.ts";

// The real server and panel; TDLib and the browser's Notification are stand-ins, so no test
// ever raises a system notification or window.
class FakeNotification {
  static permission: NotificationPermission = "granted";
  static shown: FakeNotification[] = [];
  static failures = 0;
  onclick: (() => void) | null = null;
  close = vi.fn();
  constructor(readonly title: string, readonly options: NotificationOptions) {
    // Mobile Chrome throws here even with permission granted.
    if (FakeNotification.failures > 0) { FakeNotification.failures--; throw new TypeError("Illegal constructor"); }
    FakeNotification.shown.push(this);
  }
  static requestPermission = vi.fn(async () => FakeNotification.permission);
}

const chatId = -42;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  cleanup();
  for (const run of cleanups.splice(0).reverse()) await run();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  FakeNotification.shown = [];
  FakeNotification.permission = "granted";
  FakeNotification.failures = 0;
  delete (window as { bbDesktop?: unknown }).bbDesktop;
  // The panel restores the last conversation, which would then count as open and stay quiet.
  localStorage.clear();
  sessionStorage.clear();
});

async function start({ saved = true, authorization = "authorizationStateReady", refusedParameters = 0 } = {}) {
  let refusals = refusedParameters;
  vi.stubGlobal("Notification", FakeNotification);
  const app = await loadPluginApp(() => import("../app.tsx"));
  const directory = await mkdtemp(join(tmpdir(), "telegram-notices-"));
  const database = new Database(join(directory, "plugin.sqlite"));
  if (saved) {
    await mkdir(join(directory, "tdlib"));
    await writeFile(join(directory, "tdlib", "td.binlog"), "fixture");
  }
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-telegram",
    settings: { sessionKey: Buffer.alloc(32, 7).toString("base64"), language: "ru" } });
  vi.spyOn(bb.storage, "database").mockReturnValue(database);
  vi.spyOn(tdjson, "findTdjsonLibrary").mockReturnValue("fixture");
  vi.spyOn(credentials, "readCredentials").mockReturnValue({ apiId: 1, apiHash: "fixture" });
  let receive!: (event: tdjson.TdObject) => void;
  const closed = vi.fn(async () => {});
  const actual = telegram.createTelegram;
  const message = (id: number, text = "Привет из вымышленного чата") => ({ "@type": "message", chat_id: chatId, id,
    date: Math.floor(Date.now() / 1000), is_outgoing: false,
    content: { "@type": "messageText", text: { "@type": "formattedText", text, entities: [] } } });
  const opened = vi.spyOn(telegram, "createTelegram").mockImplementation((options, _, ...listeners) =>
    actual(options, (_library, onUpdate) => {
      receive = onUpdate;
      return { close: closed, request: async (query) => {
        switch (query["@type"]) {
          case "getAuthorizationState": return { "@type": refusedParameters ? "authorizationStateWaitTdlibParameters" : authorization };
          case "setTdlibParameters":
            // The old helper of a quickly restarted server still holds the database.
            if (refusals > 0) { refusals--; throw new tdjson.TdError(400); }
            queueMicrotask(() => onUpdate({ "@type": "updateAuthorizationState", authorization_state: { "@type": "authorizationStateReady" } }));
            return { "@type": "ok" };
          case "getMe": return { "@type": "user", id: 111 };
          case "getChats": return { "@type": "chats", chat_ids: [chatId] };
          case "loadChats": throw new tdjson.TdError(404);
          case "getChat": return { "@type": "chat", id: chatId, title: "Вымышленный чат", unread_count: 0,
            type: { "@type": "chatTypeBasicGroup", basic_group_id: 42 }, last_message: message(20) };
          case "getChatHistory": return { "@type": "messages", messages: query.from_message_id ? [] : [message(20)] };
          case "getMessage": return message(Number(query.message_id));
          default: throw new tdjson.TdError(400);
        }
      } };
    }, ...listeners));
  const documents: ReturnType<typeof renderSlot>[] = [];
  // One event at a time: overlapping act() calls stop React from running effects.
  let delivering: Promise<void> = Promise.resolve();
  vi.spyOn(bb.realtime, "publish").mockImplementation((channel, payload) => {
    delivering = delivering.then(async () => {
      for (const page of documents) await page.behavior.emitRealtime(channel, payload);
    });
  });
  await activate(bb);
  cleanups.push(async () => { await harness.lifecycle.dispose(); database.close(); await rm(directory, { recursive: true, force: true }); });
  const claims: { page: number; claimed: unknown }[] = [];
  function render(slot: unknown, props: object) {
    const index = documents.length;
    const page = renderSlot(slot as never, props as never, { settings: { language: "ru" }, rpc: {
      status: () => harness.behavior.callRpc("status", null), connect: () => harness.behavior.callRpc("connect", null),
      sessionRpc: async (input: unknown) => {
        const value = await harness.behavior.callRpc("sessionRpc", input);
        if ((input as { method: string }).method === "claimMessageNotification") claims.push({ page: index, claimed: value });
        return value;
      },
    } });
    documents.push(page);
    return page;
  }
  const overlay = () => render(app.appOverlays.find(({ id }) => id === "message-alerts")!, {});
  const panel = async () => {
    await delivering;
    return render(app.navPanels.find(({ id }) => id === "telegram")!, { subPath: "" });
  };
  const ready = () => vi.waitFor(async () => {
    expect((await harness.behavior.callRpc("status", null) as { state: string }).state).toBe("ready");
  }, { timeout: 30_000 });
  function notify(id: number, { silent = false, preview = true, topic = undefined as number | undefined } = {}) {
    receive({ "@type": "updateNewChat", chat: { "@type": "chat", id: chatId, title: "Вымышленный чат" } });
    receive({ "@type": "updateNotificationGroup", notification_group_id: 1, chat_id: chatId, removed_notification_ids: [],
      added_notifications: [{ "@type": "notification", id, date: Math.floor(Date.now() / 1000), is_silent: silent,
        type: { "@type": "notificationTypeNewMessage", show_preview: preview, message: { ...message(20 + id),
          ...(topic ? { topic_id: { "@type": "messageTopicForum", forum_topic_id: topic } } : {}) } } }] });
  }
  const remove = (id: number) => receive({ "@type": "updateNotificationGroup", notification_group_id: 1, chat_id: chatId,
    added_notifications: [], removed_notification_ids: [id] });
  const newMessage = (id: number) => receive({ "@type": "updateNewMessage", message: message(id) });
  return { harness, opened, closed, overlay, panel, ready, notify, remove, newMessage, claims };
}

const shown = () => FakeNotification.shown.map(({ title, options }) => ({ title, body: options.body, silent: options.silent }));
// The plugin's own delays fire at once (skipDelays), so anything still coming is queued ahead of this.
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
// The claim delay (400 ms) and the autostart retry pause (2 s), checked to have come up.
function skipDelays(...periods: number[]) {
  const restore = skipTimers(...periods);
  cleanups.unshift(async () => restore());
}

describe.runIf(process.platform === "darwin")("notifications without an open Telegram page", () => {
  test("connects a saved session by itself and announces each notification once, from the overlay", async () => {
    skipDelays(400);
    const host = await start();
    await host.ready();
    const page = host.overlay();
    host.newMessage(19); // A muted chat: TDLib reports the message but no notification.
    await settle();
    expect(shown()).toEqual([]);
    host.notify(1);
    await vi.waitFor(() => expect(FakeNotification.shown).toHaveLength(1), { timeout: 2000 });
    host.notify(2, { silent: true });
    host.notify(3, { preview: false });
    await vi.waitFor(() => expect(FakeNotification.shown).toHaveLength(3), { timeout: 2000 });
    expect(shown()).toEqual([
      { title: "Вымышленный чат", body: "Привет из вымышленного чата", silent: false },
      { title: "Вымышленный чат", body: "Привет из вымышленного чата", silent: true },
      { title: "Вымышленный чат", body: "Новое сообщение", silent: false },
    ]);
    host.remove(2);
    await vi.waitFor(() => expect(FakeNotification.shown[1]!.close).toHaveBeenCalled());
    expect(FakeNotification.shown[0]!.close).not.toHaveBeenCalled();
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();

    vi.spyOn(window, "focus").mockImplementation(() => {});
    FakeNotification.shown[0]!.onclick!();
    expect(page.inspection.navigateCalls).toEqual([{ method: "toPluginPanel", path: "telegram" }]);
    const opened = await host.panel();
    await waitFor(() => expect(opened.getByRole("heading", { name: "Вымышленный чат" })).toBeTruthy(), { timeout: 7000 });
  }, 45_000);

  test("lets exactly one of two BB documents announce, and the other take over when it closes", async () => {
    skipDelays(400);
    const host = await start();
    await host.ready();
    const pages = [host.overlay(), host.overlay()];
    host.notify(1);
    await vi.waitFor(() => expect(host.claims).toHaveLength(2), { timeout: 2000 });
    await settle();
    expect(FakeNotification.shown).toHaveLength(1);
    const winner = host.claims.find(({ claimed }) => claimed === true)!.page;
    pages[winner]!.lifecycle.unmount();
    host.notify(2);
    await vi.waitFor(() => expect(FakeNotification.shown).toHaveLength(2), { timeout: 2000 });
    await settle();
    expect(FakeNotification.shown).toHaveLength(2);
  }, 45_000);

  test("hands the notification to the other document when the claimer cannot show it", async () => {
    skipDelays(400);
    const host = await start();
    await host.ready();
    host.overlay();
    host.overlay();
    FakeNotification.failures = 1;
    host.notify(1);
    await vi.waitFor(() => expect(FakeNotification.shown).toHaveLength(1), { timeout: 2000 });
    await settle();
    expect(FakeNotification.shown).toHaveLength(1);
    expect(host.claims.filter(({ claimed }) => claimed === true)).toHaveLength(2);
  }, 45_000);

  test("lets the desktop app claim first and other documents only after it", async () => {
    skipDelays(400);
    const host = await start();
    await host.ready();
    host.overlay(); // An ordinary browser, mounted first.
    (window as { bbDesktop?: unknown }).bbDesktop = {};
    host.overlay(); // The BB desktop app.
    host.notify(1);
    await vi.waitFor(() => expect(FakeNotification.shown).toHaveLength(1), { timeout: 2000 });
    await vi.waitFor(() => expect(host.claims).toHaveLength(2), { timeout: 2000 });
    expect(host.claims).toEqual([{ page: 1, claimed: true }, { page: 0, claimed: false }]);
  }, 45_000);

  test("says nothing about the conversation that is open, visible and focused", async () => {
    skipDelays(400);
    const host = await start();
    await host.ready();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    host.overlay();
    const page = await host.panel();
    await waitFor(() => expect(page.getAllByText("Вымышленный чат").length).toBeGreaterThan(0), { timeout: 7000 });
    fireEvent.click(page.getAllByText("Вымышленный чат")[0]!.closest("button")!);
    await waitFor(() => expect(page.getByRole("heading", { name: "Вымышленный чат" })).toBeTruthy(), { timeout: 7000 });
    await settle();
    host.notify(1);
    await vi.waitFor(() => expect(host.claims).toHaveLength(1), { timeout: 2000 });
    await settle();
    expect(shown()).toEqual([]);
    // Without focus the same conversation is announced again.
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    fireEvent.blur(window);
    await settle();
    host.notify(2);
    await vi.waitFor(() => expect(FakeNotification.shown).toHaveLength(1), { timeout: 2000 });
  }, 45_000);

  test("stays quiet about the focused forum topic and announces its neighbour", async () => {
    skipDelays(400);
    const host = await start();
    await host.ready();
    host.overlay();
    const { connectionId } = await host.harness.behavior.callRpc("status", null) as { connectionId: string };
    await host.harness.behavior.callRpc("sessionRpc", { connectionId, method: "viewChat",
      payload: { view: "00000000-0000-4000-8000-000000000009", chatId: String(chatId), topicId: 17 } });
    host.notify(1, { topic: 17 });
    await vi.waitFor(() => expect(host.claims).toHaveLength(1), { timeout: 2000 });
    host.notify(2, { topic: 18 });
    await vi.waitFor(() => expect(FakeNotification.shown).toHaveLength(1), { timeout: 2000 });
    await settle();
    expect(host.claims.map(({ claimed }) => claimed)).toEqual([false, true]);
  }, 45_000);

  test("keeps the in-window card only as the fallback without permission", async () => {
    skipDelays(400);
    const host = await start();
    await host.ready();
    FakeNotification.permission = "default";
    host.overlay();
    const page = await host.panel();
    await waitFor(() => expect(page.getAllByText("Вымышленный чат").length).toBeGreaterThan(0), { timeout: 7000 });
    host.notify(1);
    await waitFor(() => expect(page.container.querySelector(".mtg-toast-card")).toBeTruthy(), { timeout: 2000 });
    expect(shown()).toEqual([]);
    expect(host.claims).toEqual([]);
    page.lifecycle.unmount();
    FakeNotification.permission = "granted";
    const again = await host.panel();
    await waitFor(() => expect(again.getAllByText("Вымышленный чат").length).toBeGreaterThan(0), { timeout: 7000 });
    host.notify(2);
    await vi.waitFor(() => expect(FakeNotification.shown).toHaveLength(1), { timeout: 2000 });
    await settle();
    expect(again.container.querySelector(".mtg-toast-card")).toBeNull();
  }, 45_000);

  test("tries again when TDLib refuses the database of a just restarted server", async () => {
    skipDelays(400, 2_000);
    // One start asks twice (new and old parameter form).
    const host = await start({ refusedParameters: 2 });
    await host.ready();
    expect(host.opened).toHaveBeenCalledTimes(2);
    host.overlay();
    host.notify(1);
    await vi.waitFor(() => expect(FakeNotification.shown).toHaveLength(1), { timeout: 2000 });
  }, 45_000);

  test("does not start TDLib when there is no saved session", async () => {
    const host = await start({ saved: false });
    await settle();
    expect(host.opened).not.toHaveBeenCalled();
  });

  test("closes a saved session that turns out to be signed out instead of waiting for a QR scan", async () => {
    const host = await start({ authorization: "authorizationStateWaitPhoneNumber" });
    await vi.waitFor(() => expect(host.closed).toHaveBeenCalledOnce(), { timeout: 10_000 });
    expect((await host.harness.behavior.callRpc("status", null) as { state: string }).state).toBe("idle");
  }, 30_000);
});
