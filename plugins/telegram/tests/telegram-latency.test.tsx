// @vitest-environment jsdom
import { fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { localMigrations } from "../src/adapters/bb/local-store.ts";
import { unconfirmedGiftSendMigrations } from "../src/adapters/bb/unconfirmed-gift-sends.ts";
import { unconfirmedInvitePaymentMigrations } from "../src/adapters/bb/unconfirmed-invite-payments.ts";
import { embedMigration } from "../src/adapters/bb/embed-resources.ts";
import { miniAppDeviceStorageMigration, miniAppLocationAccessMigration } from "../src/adapters/bb/mini-app-device-storage.ts";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, test, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import activate from "../server.ts";
import * as telegram from "../src/adapters/bb/telegram.ts";
import * as tdjson from "../src/adapters/bb/tdjson.ts";
import * as credentials from "../src/adapters/bb/credentials.ts";
import { privateHistoryMigration, privateMediaMigration } from "../src/adapters/bb/private-history.ts";
import { channelPostReceiptMigrations } from "../src/adapters/bb/channel-post-receipts.ts";

// Transforming the whole app takes seconds on a busy machine: load it before any test's clock starts.
await import("../app.tsx");

test.runIf(process.platform === "darwin")("refreshes the changed row without fetching unrelated history and opens read chats in one RPC", async () => {
  const app = await loadPluginApp(() => import("../app.tsx"));
  const panel = app.navPanels.find(({ id }) => id === "telegram")!;
  const directory = await mkdtemp(join(tmpdir(), "telegram-latency-"));
  const database = new Database(join(directory, "plugin.sqlite"));
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-telegram" });
  const actual = telegram.createTelegram;
  let update!: (event: tdjson.TdObject) => void;
  let title = "Other";
  const methods: string[] = [];
  const calls: string[] = [];
  const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const ids = Array.from({ length: 10 }, (_, i) => i + 1);
  try {
    for (const sql of [...channelPostReceiptMigrations, privateHistoryMigration, privateMediaMigration, miniAppDeviceStorageMigration, miniAppLocationAccessMigration, embedMigration, ...localMigrations, ...unconfirmedGiftSendMigrations, ...unconfirmedInvitePaymentMigrations]) database.exec(sql);
    vi.spyOn(bb.storage, "database").mockReturnValue(database);
    vi.spyOn(bb.storage, "migrate").mockImplementation(() => {});
    vi.spyOn(tdjson, "findTdjsonLibrary").mockReturnValue("fixture");
    vi.spyOn(credentials, "readCredentials").mockReturnValue({ apiId: 1, apiHash: "fixture" });
    vi.spyOn(telegram, "createTelegram").mockImplementation((options, _, ...listeners) => actual(options, (_library, receive) => {
      update = receive;
      return { close: async () => {}, request: async q => {
        methods.push(q["@type"]);
        await delay(q["@type"] === "getAuthorizationState" ? 80 : 5);
        switch (q["@type"]) {
          case "getAuthorizationState": return { "@type": "authorizationStateReady" };
          case "getMe": return { "@type": "user", id: 111 };
          case "getChats": return { "@type": "chats", chat_ids: ids };
          case "loadChats": throw new tdjson.TdError(404);
          case "getChat": return { "@type": "chat", id: q.chat_id, title: q.chat_id === 2 ? title : "Chat " + q.chat_id,
            type: { "@type": "chatTypePrivate", user_id: q.chat_id }, unread_count: 0, last_read_inbox_message_id: 20,
            last_message: { "@type": "message", id: 20 } };
          case "getChatHistory": return { "@type": "messages", messages: q.from_message_id ? [] : [{
            "@type": "message", chat_id: q.chat_id, id: 20, date: 1700000000,
            content: { "@type": "messageText", text: { "@type": "formattedText", text: "Body " + q.chat_id } },
          }] };
          default: throw new Error("Unexpected request " + q["@type"]);
        }
      } };
    }, ...listeners));
    await activate(bb);
    await harness.behavior.setSettings({ sessionKey: Buffer.alloc(32, 7).toString("base64") });
    const call = async (method: string, input: unknown) => {
      await delay(25);
      return harness.behavior.callRpc(method, input);
    };
    const start = performance.now();
    const page = renderSlot(panel, { subPath: "" }, { rpc: {
      status: () => call("status", null), connect: () => call("connect", null),
      sessionRpc: (input: unknown) => {
        if (!input || typeof input !== "object" || !("method" in input) || typeof input.method !== "string") {
          throw new Error("Missing session method");
        }
        if (["localChatPage", "localHistory", "storageStatus", "configureStorage"].includes(input.method)) return call("sessionRpc", input);
        if (input.method === "folderLayout") return { folders: [], mainPosition: 0 };
        if (input.method === "pinnedMessage") return null;
        if (!["chatPage", "unreadHistory", "history"].includes(input.method)) throw new Error("unused");
        calls.push(input.method);
        return call("sessionRpc", input);
      },
    } });
    const events: string[] = [];
    vi.spyOn(bb.realtime, "publish").mockImplementation((channel, payload) => {
      events.push(channel);
      void page.behavior.emitRealtime(channel, payload);
    });
    try {
      const shown = (text: string) => waitFor(() => expect(page.queryAllByText(text).length).toBeGreaterThan(0), { timeout: 7000, interval: 10 });
      await shown("Chat 1");
      const cold = Math.round(performance.now() - start);
      const switches: number[] = [];
      calls.length = 0;
      for (const id of [1, 3, 4, 5, 6]) {
        const button = page.getAllByText("Chat " + id)[0]!.closest("button")!;
        const now = performance.now();
        fireEvent.click(button);
        await shown("Body " + id);
        switches.push(Math.round(performance.now() - now));
      }
      const opens = calls.length;
      calls.length = methods.length = 0;
      const now = performance.now();
      title = "Renamed";
      update({ "@type": "updateChatTitle", chat_id: 2, title });
      await shown(title);
      const row = Math.round(performance.now() - now);
      const lookups = methods.filter(method => method === "getChat").length;
      console.log(JSON.stringify({ cold, switches, row, lookups, opens, calls }));
      expect(calls).not.toContain("history");
      expect(lookups).toBe(1);
      expect(events).toContain("telegram-session-ready");
      expect(opens).toBe(5);
      calls.length = 0;
      update({ "@type": "updateMessageEdited", chat_id: 6, message_id: 20 });
      await waitFor(() => expect(calls).toContain("history"));
      calls.length = 0;
      await page.behavior.emitRealtime("telegram-chat-changed", { connectionId: "stale", ids: ["6"] });
      expect(calls).toEqual([]);
      await page.behavior.emitRealtime("telegram-chat-changed", {});
      await waitFor(() => expect(calls).toContain("history"));
    } finally { page.lifecycle.unmount(); }
  } finally {
    await harness.lifecycle.dispose();
    vi.restoreAllMocks();
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 45000);
