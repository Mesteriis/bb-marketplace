// @vitest-environment jsdom
import { act, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { Message } from "../src/core/demo.ts";
import { TelegramPage } from "../src/ui/telegram-page.tsx";

// jsdom has no layout: the pinned bar reports the height a browser gives it.
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true,
    get() { return (this as HTMLElement).classList.contains("mtg-pinned") ? 50 : 0; } });
});
afterEach(() => {
  delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
  localStorage.clear();
});

const painted = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve))));
const pin: Message = { id: "7", author: "T", time: "09:00", text: "Synthetic pinned text" };

function page() {
  const pending: Array<{ resolve: (message: Message | null) => void; reject: (error: Error) => void }> = [];
  const loadPinned = (_id: string) => new Promise<Message | null>((resolve, reject) => { pending.push({ resolve, reject }); });
  const chat = (id: string, name: string) => ({ id, name, initials: "F", color: "#246dbd", subtitle: "Direct message" as const, messages: [] });
  const live = {
    chats: [chat("1", "First"), chat("2", "Second")], folders: [], list: "main" as const, selectList: () => {}, refresh: () => {},
    loading: false, error: "", liveRevision: 0, findChats: async () => [], sendText: async () => ({ state: "failed" as const }),
    loadHistory: async () => ({ before: null, messages: [] }), loadPinned,
  };
  const view = render(<TelegramPage connectionScope="account-1" live={live} />);
  const open = async (name: string) => {
    await act(async () => { fireEvent.click(within(view.container).getByText(name, { selector: ".mtg-row strong" })); });
  };
  const answer = async (message: Message | null) => {
    await act(async () => { pending.splice(0).forEach(({ resolve }) => resolve(message)); });
    await painted();
  };
  const fail = async () => { await act(async () => { pending.splice(0).forEach(({ reject }) => reject(new Error("offline"))); }); };
  const room = () => view.container.querySelector<HTMLElement>(".mtg-pinned-room");
  const bar = () => view.container.querySelector<HTMLElement>(".mtg-pinned");
  /** «First» с ответом `first` и отрисован, затем открыт «Second». */
  const leave = async (first: Message | null) => { await open("First"); await answer(first); await open("Second"); await answer(null); };
  return { view, live, open, answer, fail, room, bar, leave };
}

test("a return to a chat holds the pinned bar's place until the answer", async () => {
  const stand = page();
  await stand.leave(pin);
  await stand.open("First");

  expect(stand.room()?.style.blockSize).toBe("50px");
  expect(stand.bar()).toBeNull();
  expect(stand.view.queryByText("Synthetic pinned text")).toBeNull();

  await stand.answer(pin);

  expect(stand.room()).toBeNull();
  expect(stand.bar()).not.toBeNull();
});

test("a first visit and a chat without a pin hold no place", async () => {
  const stand = page();
  await stand.open("First");
  expect(stand.room()).toBeNull();
  await stand.answer(null);
  await stand.open("Second");
  await stand.answer(null);
  await stand.open("First");

  expect(stand.room()).toBeNull();
});

test("a pin that was removed gives its place back and is not remembered", async () => {
  const stand = page();
  await stand.leave(pin);
  await stand.open("First");
  await stand.answer(null);
  expect(stand.room()).toBeNull();
  expect(stand.bar()).toBeNull();

  await stand.open("Second");
  await stand.answer(null);
  await stand.open("First");

  expect(stand.room()).toBeNull();
});

test("a failed answer does not keep an empty place", async () => {
  const stand = page();
  await stand.leave(pin);
  await stand.open("First");
  await stand.fail();

  expect(stand.room()).toBeNull();
});

test("another account does not get the remembered place", async () => {
  const stand = page();
  await stand.leave(pin);
  stand.view.rerender(<TelegramPage connectionScope="account-2" live={stand.live} />);
  await stand.open("First");

  expect(stand.room()).toBeNull();
});
