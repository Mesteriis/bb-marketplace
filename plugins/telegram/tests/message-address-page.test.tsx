// @vitest-environment jsdom
// Страница Telegram по адресу сообщения: открывает чат у сообщения и убирает адрес.
import { act, cleanup, configure, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, expect, test, vi } from "vitest";

afterEach(cleanup);
// The whole app is mounted: the defaults of 1 s and 5 s are not enough on a loaded machine.
configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });

const chat = { id: "1001", name: "Linked chat", initials: "L", color: "#246dbd", subtitle: "Direct message", messages: [] };
const replaced = { method: "toPluginPanel", path: "telegram", options: { replace: true } };

async function page(subPath: string, state: "ready" | "qr" = "ready") {
  const app = await loadPluginApp(() => import("../app.tsx"));
  const panel = app.navPanels.find(({ id }) => id === "telegram")!;
  const rpc = {
    status: () => state === "ready" ? { state } : { state, link: "tg://login?token=fixture" },
    accountSelection: () => ({ selected: "primary", accounts: [{ id: "primary", label: "Home" }] }),
    notificationChat: vi.fn(() => chat),
    messageContext: vi.fn(() => [{ id: "5", text: "Linked fixture", author: "Fixture", time: "" }]),
    chatPage: () => ({ chats: [], nextOffset: null }),
    history: () => ({ before: null, messages: [] }),
  };
  return { rpc, view: renderSlot(panel, { subPath }, { rpc }) };
}

test("opens the chat at the message and replaces the address", async () => {
  const { view } = await page("primary/1001/5");
  expect(await view.findByText("Linked fixture")).toBeTruthy();
  await waitFor(() => expect(view.navigateCalls).toContainEqual(replaced));
});

test("says the address is from another account and asks nothing about the chat", async () => {
  const { view, rpc } = await page("3f2504e0-4f89-41d3-9a0c-0305e82c3301/1001/5");
  expect((await view.findByRole("alert")).textContent).toContain("This message is from another Telegram account.");
  expect(view.navigateCalls).toContainEqual(replaced);
  expect(rpc.notificationChat).not.toHaveBeenCalled();
  expect(rpc.messageContext).not.toHaveBeenCalled();
});

test("drops the address on the sign-in screen", async () => {
  const { view, rpc } = await page("primary/1001/5", "qr");
  await waitFor(() => expect(view.navigateCalls).toContainEqual(replaced));
  expect(rpc.notificationChat).not.toHaveBeenCalled();
});

test.each([
  ["an unknown chat", () => { throw new Error("unknown"); }],
  ["a secret chat", () => null],
])("says it could not open %s and replaces the address", async (_name, load) => {
  const { view, rpc } = await page("primary/1001/5");
  rpc.notificationChat.mockImplementation(load as never);
  expect((await view.findByRole("alert")).textContent).toContain("Could not open this Telegram chat.");
  await waitFor(() => expect(view.navigateCalls).toContainEqual(replaced));
  expect(rpc.messageContext).not.toHaveBeenCalled();
  expect(view.queryByText("Linked fixture")).toBeNull();
});

test("opens the chat and says that the message is no longer available", async () => {
  const { view, rpc } = await page("primary/1001/5");
  rpc.messageContext.mockImplementation(() => []);
  expect(await view.findByText("This message is no longer available.")).toBeTruthy();
  expect(view.navigateCalls).toContainEqual(replaced);
});

test("the address wins over the conversation the page would restore", async () => {
  const navigationScope = "b".repeat(64);
  localStorage.setItem(`makosh.telegram.conversation.${navigationScope}`, JSON.stringify({ id: "42", list: "main" }));
  const app = await loadPluginApp(() => import("../app.tsx"));
  const panel = app.navPanels.find(({ id }) => id === "telegram")!;
  let restore!: (value: unknown) => void;
  const restored = new Promise((resolve) => { restore = resolve; });
  const view = renderSlot(panel, { subPath: "primary/1001/5" }, { rpc: {
    status: () => ({ state: "ready", navigationScope }),
    accountSelection: () => ({ selected: "primary", accounts: [{ id: "primary", label: "Home" }] }),
    notificationChat: () => chat,
    messageContext: () => [{ id: "5", text: "Linked fixture", author: "Fixture", time: "" }],
    resumeConversation: () => restored,
    chatPage: () => ({ chats: [], nextOffset: null }),
    history: () => ({ before: null, messages: [] }),
  } });
  expect(await view.findByText("Linked fixture")).toBeTruthy();
  await act(async () => restore({ chat: { ...chat, id: "42", name: "Restored chat" }, list: "main" }));
  expect(view.getByText("Linked fixture")).toBeTruthy();
});

test("drops the target when the account connection changes while the chat is loading", async () => {
  const app = await loadPluginApp(() => import("../app.tsx"));
  const panel = app.navPanels.find(({ id }) => id === "telegram")!;
  let connectionId = "00000000-0000-4000-8000-000000000001";
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const methods: string[] = [];
  const view = renderSlot(panel, { subPath: "primary/1001/5" }, { rpc: {
    status: () => ({ state: "ready", connectionId }),
    accountSelection: () => ({ selected: "primary", accounts: [{ id: "primary", label: "Home" }] }),
    sessionRpc: async (input: unknown) => {
      const { method } = input as { method: string };
      methods.push(method);
      if (method === "notificationChat") { await pending; return chat; }
      if (method === "chatPage") return { chats: [], nextOffset: null };
      throw new Error("not in this test");
    },
  } });
  await waitFor(() => expect(methods).toContain("notificationChat"));
  connectionId = "00000000-0000-4000-8000-000000000002";
  await waitFor(() => expect(view.navigateCalls).toContainEqual(replaced), { timeout: 15_000 });
  await act(async () => release());
  expect(methods).not.toContain("messageContext");
});

const connectionId = "00000000-0000-4000-8000-000000000001";
const ready = { state: "ready", connectionId, draftScope: "00000000-0000-4000-8000-0000000000aa" };

async function coldStart(status: (poll: number) => unknown) {
  const app = await loadPluginApp(() => import("../app.tsx"));
  const panel = app.navPanels.find(({ id }) => id === "telegram")!;
  let poll = 0;
  const answers: Record<string, unknown> = { notificationChat: chat, chatPage: { chats: [], nextOffset: null },
    history: { before: null, messages: [] }, messageContext: [{ id: "5", text: "Linked fixture", author: "Fixture", time: "" }] };
  return renderSlot(panel, { subPath: "primary/1001/5" }, { rpc: {
    status: () => status(poll++),
    accountSelection: () => ({ selected: "primary", accounts: [{ id: "primary", label: "Home" }] }),
    sessionRpc: (input: unknown) => {
      const { method } = input as { method: string };
      if (method in answers) return answers[method];
      throw new Error("not in this test");
    },
  } });
}

test("keeps the address while the plugin cannot be reached", async () => {
  const view = await coldStart((poll) => { if (!poll) throw new Error("down"); return ready; });
  expect(await view.findByText("Linked fixture")).toBeTruthy();
  expect(view.navigateCalls).toContainEqual(replaced);
});

test("opens the message when the same connection gets its draft scope later", async () => {
  const view = await coldStart((poll) => poll ? ready : { state: "ready", connectionId });
  await waitFor(() => expect(view.navigateCalls).toContainEqual(replaced));
  expect(await view.findByText("Linked fixture")).toBeTruthy();
});

test("leaves the address in place for as long as the server does not answer", async () => {
  let up = false;
  const view = await coldStart(() => { if (!up) throw new Error("down"); return ready; });
  await view.findByText("Cannot reach the Telegram plugin.");
  expect(view.navigateCalls).toEqual([]);
  up = true;
  await waitFor(() => expect(view.navigateCalls).toContainEqual(replaced));
  expect(await view.findByText("Linked fixture")).toBeTruthy();
});
