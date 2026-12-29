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

// The real panel and server; only TDLib is replaced.
test.runIf(process.platform === "darwin")("counts chat switches made in the panel and reports them through the CLI", async () => {
  const app = await loadPluginApp(() => import("../app.tsx"));
  const panel = app.navPanels.find(({ id }) => id === "telegram")!;
  const directory = await mkdtemp(join(tmpdir(), "telegram-switch-timing-"));
  const database = new Database(join(directory, "plugin.sqlite"));
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-telegram" });
  const actual = telegram.createTelegram;
  const ids = Array.from({ length: 10 }, (_, i) => i + 1);
  try {
    for (const sql of [...channelPostReceiptMigrations, privateHistoryMigration, privateMediaMigration, miniAppDeviceStorageMigration, miniAppLocationAccessMigration, embedMigration, ...localMigrations, ...unconfirmedGiftSendMigrations, ...unconfirmedInvitePaymentMigrations]) database.exec(sql);
    vi.spyOn(bb.storage, "database").mockReturnValue(database);
    vi.spyOn(bb.storage, "migrate").mockImplementation(() => {});
    vi.spyOn(tdjson, "findTdjsonLibrary").mockReturnValue("fixture");
    vi.spyOn(credentials, "readCredentials").mockReturnValue({ apiId: 1, apiHash: "fixture" });
    vi.spyOn(telegram, "createTelegram").mockImplementation((options, _, ...listeners) => actual(options, () => {
      return { close: async () => {}, request: async q => {
        switch (q["@type"]) {
          case "getAuthorizationState": return { "@type": "authorizationStateReady" };
          case "getMe": return { "@type": "user", id: 111 };
          case "getChats": return { "@type": "chats", chat_ids: ids };
          case "loadChats": throw new tdjson.TdError(404);
          case "getChat": return { "@type": "chat", id: q.chat_id, title: "Chat " + q.chat_id,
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
    await harness.behavior.setSettings({ sessionKey: Buffer.alloc(32, 7).toString("base64"), performanceCounters: true });
    const page = renderSlot(panel, { subPath: "" }, { settings: { performanceCounters: true }, rpc: {
      status: () => harness.behavior.callRpc("status", null), connect: () => harness.behavior.callRpc("connect", null),
      sessionRpc: (input: unknown) => {
        const { method } = input as { method: string };
        if (method === "folderLayout") return { folders: [], mainPosition: 0 };
        if (method === "pinnedMessage") return null;
        if (!["chatPage", "unreadHistory", "history", "localChatPage", "localHistory", "recordPerf"].includes(method)) throw new Error("unused");
        return harness.behavior.callRpc("sessionRpc", input);
      },
    } });
    vi.spyOn(bb.realtime, "publish").mockImplementation((channel, payload) => { void page.behavior.emitRealtime(channel, payload); });
    try {
      const shown = (text: string) => waitFor(() => expect(page.queryAllByText(text).length).toBeGreaterThan(0), { timeout: 7000, interval: 10 });
      await shown("Chat 1");
      for (let index = 0; index < 20; index++) {
        const id = index % 5 + 1;
        fireEvent.click(page.getAllByText("Chat " + id)[0]!.closest("button")!);
        await shown("Body " + id);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
      // Closing the panel sends what a slow run has not filled a batch with yet.
      page.lifecycle.unmount();
      await waitFor(async () => {
        const output = await harness.behavior.runCli(["perf", "--json"], { threadId: "fixture", projectId: "fixture" }) as { stdout: string };
        const { stages } = JSON.parse(output.stdout) as { stages: Record<string, { n: number }> };
        expect(stages["switch.commit"]?.n).toBe(20);
        expect(stages["switch.frame"]?.n).toBe(20);
        expect(stages["switch.total"]?.n).toBe(20);
        expect(stages["rpc.history"]?.n ?? stages["rpc.unreadHistory"]?.n).toBeGreaterThan(0);
      }, { timeout: 5000 });
    } finally { page.lifecycle.unmount(); }
  } finally {
    await harness.lifecycle.dispose();
    vi.restoreAllMocks();
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 60000);
