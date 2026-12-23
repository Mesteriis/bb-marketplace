// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { RetryMessageDelivery } from "../src/ui/message-delivery.tsx";
import { TelegramPage } from "../src/ui/telegram-page.tsx";

afterEach(() => { localStorage.clear(); });

type Rights = { text: boolean; photo: boolean; document: boolean; poll?: true };
const noPhoto: Rights = { text: true, photo: false, document: true };

function page(subtitle: "Group" | "Direct message", contentType: string) {
  const pending: Array<(rights: Rights) => void> = [];
  const retry = vi.fn(async () => "sent" as const);
  const chat = (id: string, name: string, kind: "Group" | "Direct message") => ({ id, name, initials: "F", color: "#246dbd", subtitle: kind, messages: [] });
  const message = { id: "5", author: "You", time: "", text: "Synthetic outgoing", pendingDelivery: true,
    failedDelivery: { retryAt: 0, contentType } };
  const live = {
    chats: [chat(subtitle === "Group" ? "-100" : "42", "Fixture target", subtitle), chat("43", "Fixture friend", "Direct message")],
    folders: [], list: "main" as const, selectList: () => {}, refresh: () => {}, loading: false, error: "", liveRevision: 0,
    findChats: async () => [], loadHistory: async (id: string) => ({ before: null, messages: id === "43" ? [] : [message] }),
    sendText: async () => ({ state: "failed" as const }),
    postingPermissions: () => new Promise<Rights>((resolve) => { pending.push(resolve); }),
  };
  render(<RetryMessageDelivery.Provider value={retry}><TelegramPage connectionScope="account-1" live={live} /></RetryMessageDelivery.Provider>);
  const open = async (name: RegExp) => {
    await act(async () => { fireEvent.click(within(screen.getByRole("list", { name: "Telegram chats" })).getByRole("button", { name })); });
  };
  const answer = async (rights: Rights) => { await act(async () => { pending.splice(0).forEach((resolve) => resolve(rights)); }); };
  const button = () => screen.findByRole<HTMLButtonElement>("button", { name: "Retry send" });
  return { retry, open, answer, button };
}

test.each([["Group", "messagePhoto"], ["Direct message", "messagePhoto"]] as const)(
  "in a %s the retry of a %s is unavailable when the current rights forbid it", async (subtitle, contentType) => {
    const stand = page(subtitle, contentType);
    await stand.open(/Fixture target/);
    await stand.answer(noPhoto);
    const button = await stand.button();

    expect(button.disabled).toBe(true);
    const reason = "This chat's permissions do not allow sending this kind of message.";
    expect(button.title).toBe(reason);
    expect(button.getAttribute("aria-description")).toBe(reason);
    fireEvent.click(button);
    expect(stand.retry).not.toHaveBeenCalled();
  });

test.each([["Group", "messageText"], ["Direct message", "messagePoll"]] as const)(
  "in a %s the retry of a %s the rights allow calls the server", async (subtitle, contentType) => {
    const stand = page(subtitle, contentType);
    await stand.open(/Fixture target/);
    await stand.answer(noPhoto);
    await act(async () => { fireEvent.click(await stand.button()); });

    expect(screen.queryByTitle(/permissions do not allow/)).toBeNull();
    expect(stand.retry).toHaveBeenCalledExactlyOnceWith(subtitle === "Group" ? "-100" : "42", "5");
  });

test("rights remembered from an earlier visit do not disable the retry", async () => {
  const stand = page("Group", "messagePhoto");
  await stand.open(/Fixture target/);
  await stand.answer(noPhoto);
  await stand.open(/Fixture friend/);
  await stand.open(/Fixture target/);

  expect((await stand.button()).disabled).toBe(false);
});
