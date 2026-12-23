// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { TelegramPage } from "../src/ui/telegram-page.tsx";

const allowed = { text: true, photo: true, document: true };
const denied = { text: false, photo: false, document: false };
const cannotSend = "Your account cannot send messages in this chat.";

function page() {
  const pending: Array<(permissions: typeof allowed) => void> = [];
  const postingPermissions = vi.fn((_id: string) => new Promise<typeof allowed>((resolve) => { pending.push(resolve); }));
  const sendText = vi.fn(async (_id: string, _text: string) => ({ state: "failed" as const }));
  const chat = (id: string, name: string, subtitle: "Group" | "Direct message") => ({ id, name, initials: "F", color: "#246dbd", subtitle, messages: [] });
  const live = {
    chats: [chat("-100", "Fixture group", "Group"), chat("-200", "Other group", "Group"), chat("42", "Fixture friend", "Direct message")],
    folders: [], list: "main" as const, selectList: () => {}, refresh: () => {}, loading: false, error: "", liveRevision: 0,
    findChats: async () => [], loadHistory: async () => ({ before: null, messages: [] }), sendText, postingPermissions,
  };
  const view = render(<TelegramPage connectionScope="account-1" live={live} />);
  const open = async (name: RegExp) => {
    await act(async () => { fireEvent.click(within(screen.getByRole("list", { name: "Telegram chats" })).getByRole("button", { name })); });
  };
  const answer = async (permissions: typeof allowed) => {
    await act(async () => { pending.splice(0).forEach((resolve) => resolve(permissions)); });
  };
  const visit = async (name: RegExp, permissions: typeof allowed) => { await open(name); await answer(permissions); };
  return { view, live, open, answer, visit, sendText, postingPermissions };
}

const field = () => screen.queryByRole<HTMLTextAreaElement>("textbox", { name: "Write a message" });
const send = () => screen.queryByRole<HTMLButtonElement>("button", { name: "Send message" });

test("a return to a group shows the field at once, before any answer", async () => {
  const stand = page();
  await stand.visit(/Fixture group/, allowed);
  await stand.open(/Fixture friend/);
  await stand.answer(allowed);
  await stand.open(/Fixture group/);

  expect(field()).not.toBeNull();
  expect(send()?.disabled).toBe(true);
});

test("a remembered field sends nothing until current rights arrive, then shows the refusal", async () => {
  const stand = page();
  await stand.visit(/Fixture group/, allowed);
  await stand.open(/Fixture friend/);
  await stand.answer(allowed);
  await stand.open(/Fixture group/);

  fireEvent.change(field()!, { target: { value: "Draft while waiting" } });
  fireEvent.keyDown(field()!, { key: "Enter" });
  fireEvent.click(send()!);
  fireEvent.submit(field()!.closest("form")!);
  await act(async () => {});

  expect(field()?.value).toBe("Draft while waiting");
  expect(stand.sendText).not.toHaveBeenCalled();

  await stand.answer(denied);

  expect(screen.getByText(cannotSend)).toBeTruthy();
  expect(field()).toBeNull();
  expect(stand.sendText).not.toHaveBeenCalled();
});

test("the field keeps its text and focus when current rights arrive, and then sends", async () => {
  const stand = page();
  await stand.visit(/Fixture group/, allowed);
  await stand.open(/Fixture friend/);
  await stand.answer(allowed);
  await stand.open(/Fixture group/);
  const before = field()!;
  before.focus();
  fireEvent.change(before, { target: { value: "Fixture message" } });

  await stand.answer(allowed);

  expect(field()).toBe(before);
  expect(document.activeElement).toBe(before);
  await act(async () => { fireEvent.click(send()!); });
  expect(stand.sendText.mock.calls.map(([id, text]) => [id, text])).toEqual([["-100", "Fixture message"]]);
});

test("a group that was read-only takes a message once the rights have arrived", async () => {
  const stand = page();
  await stand.visit(/Fixture group/, denied);
  await stand.open(/Fixture friend/);
  await stand.answer(allowed);
  await stand.open(/Fixture group/);

  expect(field()).toBeNull();

  await stand.answer(allowed);
  fireEvent.change(field()!, { target: { value: "Now allowed" } });
  await act(async () => { fireEvent.click(send()!); });

  expect(stand.sendText.mock.calls.map(([id, text]) => [id, text])).toEqual([["-100", "Now allowed"]]);
});

test("rights from before another chat was open are not taken for current ones", async () => {
  const stand = page();
  await stand.visit(/Fixture group/, allowed);
  // the friend's answer never arrives
  await stand.open(/Fixture friend/);
  await stand.open(/Fixture group/);

  fireEvent.change(field()!, { target: { value: "Too early" } });
  fireEvent.keyDown(field()!, { key: "Enter" });
  await act(async () => {});

  expect(send()?.disabled).toBe(true);
  expect(stand.sendText).not.toHaveBeenCalled();
});

test("another account or a reconnection starts with nothing remembered", async () => {
  const stand = page();
  await stand.visit(/Fixture group/, allowed);
  await stand.open(/Fixture friend/);
  await stand.answer(allowed);

  stand.view.rerender(<TelegramPage connectionScope="account-2" live={stand.live} />);
  await stand.open(/Fixture group/);

  expect(field()).toBeNull();
});

test("remembered chat rights open no topic composer before current rights arrive", async () => {
  const stand = page();
  const sendTopicText = vi.fn(async () => ({ state: "failed" as const }));
  stand.view.rerender(<TelegramPage connectionScope="account-1" live={{ ...stand.live, sendTopicText,
    loadForumTopics: async () => [{ id: 17, name: "Fixture topic", closed: false }],
    loadTopicHistory: async () => ({ before: null, messages: [{ id: "20", text: "Topic message", author: "Fixture", time: "" }] }) }} />);
  await stand.visit(/Fixture group/, allowed);
  await stand.open(/Fixture friend/);
  await stand.answer(allowed);
  await stand.open(/Fixture group/);
  await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Topics" })); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Fixture topic" })); });
  await screen.findByText("Topic message");

  const topicField = () => screen.queryByRole("textbox", { name: "Write a topic message" });
  expect(topicField()).toBeNull();
  // the chat's own field, remembered, is not offered inside a topic either
  expect(field()).toBeNull();

  await stand.answer(allowed);

  expect(topicField()).not.toBeNull();
  expect(sendTopicText).not.toHaveBeenCalled();
});
