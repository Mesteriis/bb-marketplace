// @vitest-environment jsdom
// Переход по адресу сообщения: что запрашивается и чем кончается в каждом исходе.
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { useMessageAddress, type MessageAddressActions } from "../src/ui/use-message-address.ts";

const address = { accountId: "primary", chatId: "1001", messageId: "5" };
const chat = { id: "1001", name: "Fixture", initials: "F", color: "#246dbd", subtitle: "Direct message", messages: [] };
const message = { id: "5", text: "Linked fixture", author: "Fixture", time: "" };

function actions(over: Partial<MessageAddressActions> = {}) {
  return {
    accounts: vi.fn(async () => ({ selected: "primary", accounts: [{ id: "primary", label: "Home" }] })),
    chat: vi.fn(async (_id: string) => chat),
    context: vi.fn(async () => [message]),
    open: vi.fn(), fail: vi.fn(), done: vi.fn(),
    ...over,
  } satisfies MessageAddressActions;
}

const start = (given: ReturnType<typeof actions>, state = { waiting: false, connection: "a" as string | undefined }) =>
  renderHook((props) => useMessageAddress(address, props.waiting, props.connection, given), { initialProps: state });

test("opens the message and then drops the address", async () => {
  const given = actions();
  start(given);
  await waitFor(() => expect(given.done).toHaveBeenCalledOnce());
  expect(given.open).toHaveBeenCalledWith({ chatId: "1001", messageId: "5" });
  expect(given.fail).not.toHaveBeenCalled();
});

test("opens a forum message in the topic the message itself belongs to", async () => {
  const given = actions({ context: vi.fn(async () => [{ ...message, id: "4", forumTopicId: 9 }, { ...message, forumTopicId: 7 }]) });
  start(given);
  await waitFor(() => expect(given.open).toHaveBeenCalledWith({ chatId: "1001", messageId: "5", topicId: 7 }));
});

test("opens a found chat even when the message is not there, so that the chat can say so", async () => {
  const given = actions({ context: vi.fn(async () => []) });
  start(given);
  await waitFor(() => expect(given.open).toHaveBeenCalledWith({ chatId: "1001", messageId: "5" }));
});

test("asks nothing about the chat when the address is from another account", async () => {
  const given = actions({ accounts: vi.fn(async () => ({ selected: "3f2504e0-4f89-41d3-9a0c-0305e82c3301", accounts: [] })) });
  start(given);
  await waitFor(() => expect(given.done).toHaveBeenCalledOnce());
  expect(given.fail).toHaveBeenCalledWith("This message is from another Telegram account.");
  expect(given.chat).not.toHaveBeenCalled();
  expect(given.context).not.toHaveBeenCalled();
  expect(given.open).not.toHaveBeenCalled();
});

test.each([
  ["an unknown chat", () => Promise.reject(new Error("unknown"))],
  ["a secret chat", () => Promise.resolve(null)],
  ["a different chat", () => Promise.resolve({ ...chat, id: "2" })],
])("says it could not open %s", async (_name, load) => {
  const given = actions({ chat: vi.fn(load) });
  start(given);
  await waitFor(() => expect(given.done).toHaveBeenCalledOnce());
  expect(given.fail).toHaveBeenCalledWith("Could not open this Telegram chat.");
  expect(given.context).not.toHaveBeenCalled();
  expect(given.open).not.toHaveBeenCalled();
});

test("waits while the connection is starting", async () => {
  const given = actions();
  const view = start(given, { waiting: true, connection: undefined });
  await act(async () => {});
  expect(given.accounts).not.toHaveBeenCalled();
  expect(given.done).not.toHaveBeenCalled();
  view.rerender({ waiting: false, connection: "a" });
  await waitFor(() => expect(given.open).toHaveBeenCalledOnce());
});

test("drops the address when nobody is signed in, and does not return to it after sign-in", async () => {
  const given = actions();
  const view = start(given, { waiting: false, connection: undefined });
  await act(async () => {});
  expect(given.done).toHaveBeenCalledOnce();
  view.rerender({ waiting: false, connection: "a" });
  await act(async () => {});
  expect(given.accounts).not.toHaveBeenCalled();
  expect(given.open).not.toHaveBeenCalled();
  expect(given.fail).not.toHaveBeenCalled();
});

test("drops the target when the connection changes while it is pending", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const given = actions({ chat: vi.fn(async (_id: string) => { await pending; return chat; }) });
  const view = start(given);
  await waitFor(() => expect(given.chat).toHaveBeenCalledOnce());
  view.rerender({ waiting: false, connection: "b" });
  await act(async () => { release(); });
  expect(given.done).toHaveBeenCalledOnce();
  expect(given.open).not.toHaveBeenCalled();
  expect(given.context).not.toHaveBeenCalled();
  expect(given.accounts).toHaveBeenCalledOnce();
});

test("keeps the target when the connection is lost for a while in the middle of the way", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const given = actions({ chat: vi.fn(async (_id: string) => { await pending; return chat; }) });
  const view = start(given);
  await waitFor(() => expect(given.chat).toHaveBeenCalledOnce());
  view.rerender({ waiting: true, connection: undefined });
  view.rerender({ waiting: false, connection: "a" });
  await act(async () => { release(); });
  await waitFor(() => expect(given.done).toHaveBeenCalledOnce());
  expect(given.open).toHaveBeenCalledOnce();
});

test("waits a bounded time for the connection to be refined, then goes on", async () => {
  vi.useFakeTimers();
  try {
    const given = actions();
    renderHook(() => useMessageAddress(address, false, "a", given, true));
    await act(async () => { await vi.advanceTimersByTimeAsync(3_900); });
    expect(given.accounts).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(given.open).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
