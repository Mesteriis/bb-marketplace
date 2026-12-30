// @vitest-environment jsdom
// Отметка прочтения: открытие по адресу отмечает то же и тогда же, что щелчок по системному уведомлению.
import { act, cleanup, configure, fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { messageTarget } from "../src/adapters/bb/message-target.ts";

configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  // Every observed row is on screen: without this jsdom would never mark anything and the test would prove nothing.
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private readonly report: IntersectionObserverCallback) {}
    observe(target: Element) {
      this.report([{ target, isIntersecting: true, intersectionRatio: 1, rootBounds: null } as unknown as IntersectionObserverEntry],
        this as unknown as IntersectionObserver);
    }
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); messageTarget.set(undefined); });

const connectionId = "00000000-0000-4000-8000-000000000001";
const chat = { id: "1001", name: "Linked chat", initials: "L", color: "#246dbd", subtitle: "Direct message", messages: [], unread: 2 };
const messages = [{ id: "6", text: "First unread fixture", author: "Fixture", time: "" },
  { id: "7", text: "Second unread fixture", author: "Fixture", time: "" }];
const history = { before: null, messages, readInbox: 5, unreadCount: 2 };

async function mount(subPath: string, rows: readonly object[] = messages) {
  const app = await loadPluginApp(() => import("../app.tsx"));
  const panel = app.navPanels.find(({ id }) => id === "telegram")!;
  const asked: { method: string; payload: unknown }[] = [];
  const page = { ...history, messages: rows };
  const answers: Record<string, unknown> = { notificationChat: chat, messageContext: rows, history: page, unreadHistory: page,
    chatPage: { chats: [chat], nextOffset: null }, markHistoryRead: true };
  const view = renderSlot(panel, { subPath }, { rpc: {
    status: () => ({ state: "ready", connectionId, draftScope: "00000000-0000-4000-8000-0000000000aa" }),
    accountSelection: () => ({ selected: "primary", accounts: [{ id: "primary", label: "Home" }] }),
    sessionRpc: (input: unknown) => {
      const { method, payload } = input as { method: string; payload: unknown };
      asked.push({ method, payload });
      if (method in answers) return answers[method];
      throw new Error("not in this test");
    },
  } });
  const marks = () => asked.filter(({ method }) => method === "markHistoryRead").map(({ payload }) => payload);
  return { view, asked, marks };
}
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });

test.each([
  ["a click on the system notification", async () => {
    const page = await mount("");
    await waitFor(() => expect(page.asked.map(({ method }) => method)).toContain("chatPage"));
    await act(async () => messageTarget.set({ connectionId, notice: { key: "notice-1", chatId: "1001", messageId: "6" } }));
    return page;
  }],
  ["the page address", () => mount("primary/1001/6")],
])("marks nothing while the message is shown and message 7 once after it is closed: %s", async (_name, open) => {
  const { view, marks } = await open();
  await view.findByRole("region", { name: "Message context" });
  await view.findAllByText("First unread fixture");
  await settle();
  expect(marks()).toEqual([]);
  fireEvent.click(view.getByRole("button", { name: "Back to conversation" }));
  await waitFor(() => expect(marks()).toEqual([{ id: "1001", messageId: "7" }]));
  await settle();
  expect(marks()).toEqual([{ id: "1001", messageId: "7" }]);
});

test("an address from another account asks nothing about the chat and marks nothing", async () => {
  const { view, asked, marks } = await mount("3f2504e0-4f89-41d3-9a0c-0305e82c3301/1001/6");
  await view.findByRole("alert");
  await settle();
  expect(marks()).toEqual([]);
  expect(asked.filter(({ payload }) => (payload as { id?: string } | null)?.id === "1001")).toEqual([]);
});

// The same history in a forum topic: a notification carries the topic, an address takes it from the message.
const inTopic = messages.map((message) => ({ ...message, forumTopicId: 9 }));

test.each([
  ["a click on the system notification", async () => {
    const page = await mount("", inTopic);
    await waitFor(() => expect(page.asked.map(({ method }) => method)).toContain("chatPage"));
    await act(async () => messageTarget.set({ connectionId, notice: { key: "notice-1", chatId: "1001", messageId: "6", topicId: 9 } }));
    return page;
  }],
  ["the page address", () => mount("primary/1001/6", inTopic)],
])("in a forum topic reads that topic around the message and marks nothing while it is shown: %s", async (_name, open) => {
  const { view, asked, marks } = await open();
  await view.findByRole("region", { name: "Message context" });
  await view.findAllByText("First unread fixture");
  await waitFor(() => expect(asked).toContainEqual({ method: "messageContext", payload: { id: "1001", messageId: "6", topicId: 9 } }));
  await settle();
  expect(marks()).toEqual([]);
});
